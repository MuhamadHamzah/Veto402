/** What a person has to know before they put real money into a wallet. */
export function RealMoney({ className = '' }: { className?: string }) {
  return (
    <p
      className={`rounded border border-[#ff9f0a]/40 bg-[#ff9f0a]/[0.05] p-3 text-xs leading-relaxed text-muted ${className}`}
    >
      <strong className="text-[#ffb340]">This is real money, so keep it small.</strong> Our contract can
      only refuse payments, never make one. We audited it ourselves, but nobody outside has yet. Your
      passkey works only on this site, and nobody can replace a lost one.
    </p>
  );
}
