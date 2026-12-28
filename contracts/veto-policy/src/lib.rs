#![no_std]
//! # `veto-policy`
//!
//! Brings the payment rules of a Veto402 vault to any OpenZeppelin smart account: a merchant
//! allowlist, a cap per payment, a cap per 24 hours, and a signature from every signer of the
//! rule. One deployed contract serves every account, and nobody can change it.
//!
//! The owner can also write down what the money is for. No contract can judge a sentence, but this
//! one keeps it where the agent cannot change it and refuses every payment that the AI guard, which
//! does judge it, has not signed.
//!
//! An account attaches it to a `CallContract(token)` rule whose signers are the agent's key and
//! the AI guard's ML-DSA key. The rule then only allows `transfer` calls on that token that pass
//! [`check_payment`].
//!
//! `enforce` emits no event, unlike the policies that ship with `stellar-accounts`. The x402
//! facilitator on Stellar refuses a payment whose simulation emits anything besides the one token
//! transfer.

use soroban_sdk::{
    auth::Context, contract, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, Env, MuxedAddress, String, TryFromVal, Vec,
};
use veto_types::{
    ContextRule, ContextRuleType, Policy, Signer, VetoError, DAY_SECONDS,
    SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

/// What the owner allows. Amounts are in the smallest unit of the rule's token.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PaymentLimits {
    /// Merchants that may be paid. `None` allows any merchant, so only the caps limit a loss.
    pub allowlist: Option<Vec<Address>>,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    /// What the agent may buy, in the owner's words. The AI guard reads it from here, never from
    /// the agent. `None` allows any purchase.
    pub purpose: Option<String>,
}

/// The limits of one rule and what it has spent in the current 24-hour window.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuleState {
    pub limits: PaymentLimits,
    pub window_start_ts: u64,
    pub window_spent: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Rule(Address, u32),
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LimitsSet {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub limits: PaymentLimits,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LimitsRemoved {
    #[topic]
    pub smart_account: Address,
    pub context_rule_id: u32,
}

#[contract]
pub struct VetoPolicy;

#[contractimpl]
impl Policy for VetoPolicy {
    type AccountParams = PaymentLimits;

    /// Called by the smart account for every payment. Panics unless the payment is allowed.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if let Err(err) = check_payment(
            e,
            &context,
            &authenticated_signers,
            &context_rule,
            &smart_account,
        ) {
            panic_with_error!(e, err);
        }
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        // Caps count one token's units, so a rule that covers every contract cannot have them.
        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, VetoError::UnvalidatedContext);
        }
        let key = DataKey::Rule(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, VetoError::AlreadyInitialized);
        }
        let state = RuleState {
            limits: install_params,
            window_start_ts: 0,
            window_spent: 0,
        };
        save_limits(e, &key, &state, smart_account, context_rule.id);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = DataKey::Rule(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, VetoError::NotInitialized);
        }
        e.storage().persistent().remove(&key);
        LimitsRemoved {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl VetoPolicy {
    /// Replaces the limits of an installed rule. What was spent in the current window still counts.
    pub fn set_limits(
        e: &Env,
        smart_account: Address,
        context_rule_id: u32,
        limits: PaymentLimits,
    ) {
        smart_account.require_auth();
        let key = DataKey::Rule(smart_account.clone(), context_rule_id);
        let Some(mut state) = e.storage().persistent().get::<_, RuleState>(&key) else {
            panic_with_error!(e, VetoError::NotInitialized);
        };
        state.limits = limits;
        save_limits(e, &key, &state, smart_account, context_rule_id);
    }

    pub fn get_rule(e: &Env, smart_account: Address, context_rule_id: u32) -> Option<RuleState> {
        e.storage()
            .persistent()
            .get(&DataKey::Rule(smart_account, context_rule_id))
    }
}

fn save_limits(
    e: &Env,
    key: &DataKey,
    state: &RuleState,
    smart_account: Address,
    context_rule_id: u32,
) {
    let limits = &state.limits;
    if limits.per_tx_cap <= 0 || limits.daily_cap < limits.per_tx_cap {
        panic_with_error!(e, VetoError::InvalidAmount);
    }
    e.storage().persistent().set(key, state);
    extend(e, key);
    LimitsSet {
        smart_account,
        context_rule_id,
        limits: limits.clone(),
    }
    .publish(e);
}

fn extend(e: &Env, key: &DataKey) {
    e.storage().persistent().extend_ttl(
        key,
        SMART_ACCOUNT_TTL_THRESHOLD,
        SMART_ACCOUNT_EXTEND_AMOUNT,
    );
}

/// Checks one payment against the rule's limits and records it.
fn check_payment(
    e: &Env,
    context: &Context,
    authenticated_signers: &Vec<Signer>,
    context_rule: &ContextRule,
    smart_account: &Address,
) -> Result<(), VetoError> {
    // The account itself does not check this for a rule that has a policy. Without it, the agent's
    // key alone would be enough and the AI guard could be left out.
    if authenticated_signers.len() != context_rule.signers.len() {
        return Err(VetoError::MissingRiskCoSignature);
    }

    let Context::Contract(call) = context else {
        return Err(VetoError::UnvalidatedContext);
    };
    if call.fn_name != symbol_short!("transfer") || call.args.len() != 3 {
        return Err(VetoError::UnvalidatedContext);
    }
    let from = Address::try_from_val(e, &call.args.get_unchecked(0))
        .map_err(|_| VetoError::UnvalidatedContext)?;
    if from != *smart_account {
        return Err(VetoError::UnvalidatedContext);
    }
    let merchant = MuxedAddress::try_from_val(e, &call.args.get_unchecked(1))
        .map_err(|_| VetoError::UnvalidatedContext)?
        .address();
    let amount =
        i128::try_from_val(e, &call.args.get_unchecked(2)).map_err(|_| VetoError::InvalidAmount)?;
    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }

    let key = DataKey::Rule(smart_account.clone(), context_rule.id);
    let mut state: RuleState = e
        .storage()
        .persistent()
        .get(&key)
        .ok_or(VetoError::NotInitialized)?;
    if let Some(allowlist) = &state.limits.allowlist {
        if !allowlist.contains(&merchant) {
            return Err(VetoError::MerchantNotAllowlisted);
        }
    }
    if amount > state.limits.per_tx_cap {
        return Err(VetoError::PerTxCapExceeded);
    }

    let now = e.ledger().timestamp();
    if now.saturating_sub(state.window_start_ts) >= DAY_SECONDS {
        state.window_start_ts = now;
        state.window_spent = 0;
    }
    state.window_spent = state
        .window_spent
        .checked_add(amount)
        .ok_or(VetoError::MathOverflow)?;
    if state.window_spent > state.limits.daily_cap {
        return Err(VetoError::DailyCapExceeded);
    }
    e.storage().persistent().set(&key, &state);
    extend(e, &key);
    Ok(())
}

#[cfg(test)]
mod tests;
