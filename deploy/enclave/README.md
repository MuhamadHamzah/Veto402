# The guard in an Intel enclave

This folder turns the AI guard into a program for an Intel TDX enclave. The guard makes its key there, so
nobody has it, and the contract `veto-enclave-verifier` checks Intel's proof on Stellar. What that is good
for, and what it cannot rule out, is in the
[documentation](https://docs.veto402.tech/trust/enclave).

| File | What it is for |
| --- | --- |
| `Dockerfile`, `build.sh` | The image. The same source code always gives the same digest |
| `docker-compose.yml` | Everything that the machine starts. The identity of the guard covers this text |

## Check our guard

On [veto402.tech/guard](https://www.veto402.tech/guard), or on your own computer:

```bash
pnpm install && pnpm build
node scripts/check-enclave-guard.mjs
```

It follows the guard from Intel's root key to the commit that its image was built from, and stops at the
first thing that is not true. Our machine is a test until about 2 January 2027. Both checks also work after
that, with the last proof that it gave.

### Check the system

The chip measured the system of the machine when it started. `packages/sdk/src/enclave.ts` has the values
that we expect. They are those of dstack 0.6.7, and you can compute them from its source code and the system
that the project published (670 MB):

```bash
git clone --depth 1 --branch v0.6.7 https://github.com/Dstack-TEE/dstack
curl -L https://github.com/Dstack-TEE/dstack/releases/download/mkosi-os-v0.6.7/dstack-0.6.7.tar.gz | tar xz
cargo run --release --manifest-path dstack/dstack/Cargo.toml --bin dstack-mr -- measure \
  --cpu 1 --memory 2G --qemu-version 8.2.2 --hotplug-off false dstack-0.6.7/metadata.json
```

## Run your own

You need a machine with [dstack](https://github.com/Dstack-TEE/dstack), for example at
[Phala Cloud](https://cloud.phala.com). Its smallest one (`tdx.small`, 1 vCPU, 2 GB) is enough and costs
about $1.50 per day.

1. Make a new deployment and paste `docker-compose.yml` as it is. The checks above compare every character.
2. Choose dstack 0.6.7, and turn on *Wipe the data disk on every boot*. The guard keeps nothing on the disk,
   so nobody can change its program there either.
3. Add no secrets. The guard needs none, and `check-enclave-guard.mjs` refuses a machine whose operator can
   change its settings.
4. Turn off *Public logs*, because they show what was bought. Leave the port 4402 open to the internet. When
   the machine runs, that address answers with the identity of the guard and its proof.
5. Run `node scripts/check-enclave-guard.mjs https://...` with that address. It prints
   `VETO402_GUARD_URL` and `VETO402_GUARD_KEY`, the two settings for your agent.

The key is new whenever the machine starts, but the identity stays the same. Before the next payment, the
agent sends the new proof to the contract by itself.

## Release a new version

A new image, setting or machine means a new identity. No wallet trusts it until its owner allows it.

1. Run the workflow `guard-image.yml` on GitHub. It builds the image twice, on two machines, and GitHub
   signs from which commit it comes.
2. Put the new digest into `docker-compose.yml`, and start the machine with it.
3. Run `node scripts/enclave-proof.mjs https://...` with the address of the machine. It uses the wallet of
   `scripts/mainnet-proof.mjs` to buy something through the new guard, and saves the guard for `/guard`.
4. Run `node scripts/arena-wallet.mjs`. It lets an agent of the wallet on `/attack` buy through the new guard.
5. Add the identity to `KNOWN_GUARDS` in `apps/web/src/lib/guards.ts`, so that the wallet page knows it.
