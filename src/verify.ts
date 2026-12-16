/**
 * Independent Premise-Verification wrapper (Blueprint §4.2 Snippet B).
 *
 * Model-agnostic: inject a `VerifierClient` and `GroundTruthClient`. The default
 * exported harness does not call any LLM; it operates on injected adapters so
 * the same gate can be tested deterministically and swapped per model class
 * (Claude, Grok, Kimi) per the routing matrix.
 */

export type Claim = string;

export type VerifierClient = {
  extractClaims(query: string): Promise<Claim[]>;
  checkClaim(claim: Claim, groundTruth: string): Promise<{ supported: boolean; reason: string }>;
};

export type GroundTruthClient = {
  lookup(claim: Claim): Promise<string>;
};

export type VerificationResult = {
  isValid: boolean;
  factualDiscrepancy: boolean;
  groundedContext: string;
  rejectionReason?: string;
};

export class PremiseVerificationHarness {
  constructor(
    private readonly verifier: VerifierClient,
    private readonly groundTruth: GroundTruthClient,
  ) {}

  async verifyInputPremise(userQuery: string): Promise<VerificationResult> {
    const claims = await this.verifier.extractClaims(userQuery);
    if (claims.length === 0) {
      return { isValid: true, factualDiscrepancy: false, groundedContext: "" };
    }

    const grounded: string[] = [];
    const discrepancies: string[] = [];
    for (const claim of claims) {
      const truth = await this.groundTruth.lookup(claim);
      grounded.push(truth);
      const verdict = await this.verifier.checkClaim(claim, truth);
      if (!verdict.supported) {
        discrepancies.push(`Claim '${claim}' refuted: ${verdict.reason}`);
      }
    }

    if (discrepancies.length > 0) {
      return {
        isValid: false,
        factualDiscrepancy: true,
        groundedContext: grounded.join("\n"),
        rejectionReason: discrepancies.join("; "),
      };
    }
    return { isValid: true, factualDiscrepancy: false, groundedContext: grounded.join("\n") };
  }
}
