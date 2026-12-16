import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

/**
 * Dial-Time Network Egress Pinning (Blueprint §Gate 1 Rb·3).
 *
 * Resolves the host once, verifies the resolved address is not loopback,
 * RFC 1918, link-local, or a known cloud-metadata endpoint, and returns the
 * pinned address so the caller can dial it directly (preventing TOCTOU rebinding).
 */

const FORBIDDEN_V4_CIDRS = [
  { base: "127.0.0.0", prefix: 8 },
  { base: "10.0.0.0", prefix: 8 },
  { base: "172.16.0.0", prefix: 12 },
  { base: "192.168.0.0", prefix: 16 },
  { base: "169.254.0.0", prefix: 16 }, // link-local + AWS/GCP metadata (169.254.169.254)
  { base: "0.0.0.0", prefix: 8 },
];

const FORBIDDEN_V6_PREFIXES = ["::1", "fe80:", "fc00:", "fd00:"];

export class EgressViolation extends Error {
  constructor(
    public readonly host: string,
    public readonly resolved: string,
    reason: string,
  ) {
    super(`egress denied: ${host} -> ${resolved} (${reason})`);
    this.name = "EgressViolation";
  }
}

export async function pinEgress(host: string): Promise<{ host: string; address: string }> {
  const { address } = await lookup(host);
  assertAddressAllowed(host, address);
  return { host, address };
}

export function assertAddressAllowed(host: string, address: string): void {
  if (isIP(address) === 4) {
    for (const cidr of FORBIDDEN_V4_CIDRS) {
      if (inCidr(address, cidr.base, cidr.prefix)) {
        throw new EgressViolation(host, address, `blocked by ${cidr.base}/${cidr.prefix}`);
      }
    }
    return;
  }
  if (isIP(address) === 6) {
    const lower = address.toLowerCase();
    for (const prefix of FORBIDDEN_V6_PREFIXES) {
      if (lower === prefix.replace(/:$/, "") || lower.startsWith(prefix)) {
        throw new EgressViolation(host, address, `blocked by IPv6 prefix ${prefix}`);
      }
    }
    return;
  }
  throw new EgressViolation(host, address, "resolved to non-IP value");
}

function inCidr(address: string, base: string, prefix: number): boolean {
  const addrInt = v4ToInt(address);
  const baseInt = v4ToInt(base);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (addrInt & mask) === (baseInt & mask);
}

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number.parseInt(octet, 10), 0) >>> 0;
}
