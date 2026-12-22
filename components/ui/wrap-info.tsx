import { InfoTooltip } from "./form-label";

export function WrapInfo({ native, wrapped }: { native: string; wrapped: string }) {
  return (
    <InfoTooltip
      ariaLabel={`Why wrap ${native}?`}
      iconClassName="size-3.5"
      tooltip={`Orbs uses ERC-20 tokens to settle orders. Wrapping converts ${native} to ${wrapped} at a 1:1 ratio. If the order doesn’t execute, the ${wrapped} stays in your wallet. You can unwrap it back to ${native} at any time.`}
    />
  );
}
