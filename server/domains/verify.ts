import dns from 'node:dns/promises';
import type { DomainRecord } from '../types.ts';

export interface DnsCheckResult {
  txtVerified: boolean;
  routingVerified: boolean;
  status: 'verified' | 'pending' | 'failed';
  sslStatus: 'awaiting_edge_config' | 'active' | 'pending';
  message: string;
}

export function buildRequiredDnsRecords(
  domain: string,
  verificationToken: string,
  baseDomain: string
): DomainRecord['dnsRecords'] {
  const targetHost = baseDomain ? `edge.${baseDomain}` : 'YOUR_HOSTING_EDGE_CNAME';
  return [
    {
      type: 'TXT',
      name: `_gogdeploy.${domain}`,
      value: `gogdeploy-verify=${verificationToken}`,
      purpose: 'Domain ownership verification',
    },
    {
      type: 'CNAME',
      name: domain,
      value: targetHost,
      purpose: baseDomain
        ? 'Route traffic to GOG Deploy hosting edge'
        : 'Configure BASE_DOMAIN & wildcard edge DNS to activate live routing',
    },
  ];
}

export async function verifyDomainDns(
  domainRecord: DomainRecord,
  baseDomain: string
): Promise<DnsCheckResult> {
  const expectedTxt = `gogdeploy-verify=${domainRecord.verificationToken}`;
  const txtHost = `_gogdeploy.${domainRecord.domain}`;

  let txtVerified = false;
  let routingVerified = false;
  const details: string[] = [];

  try {
    const txtRows = await dns.resolveTxt(txtHost);
    const flattened = txtRows.map((parts) => parts.join(''));
    if (flattened.some((val) => val.trim() === expectedTxt)) {
      txtVerified = true;
    } else {
      details.push(`TXT record found at ${txtHost}, but token does not match.`);
    }
  } catch {
    details.push(`No TXT verification record found yet at ${txtHost}.`);
  }

  if (baseDomain) {
    const expectedCname = `edge.${baseDomain}`.toLowerCase();
    try {
      const cnames = await dns.resolveCname(domainRecord.domain);
      if (cnames.some((c) => c.toLowerCase().replace(/\.$/, '') === expectedCname)) {
        routingVerified = true;
      } else {
        details.push(`CNAME currently points to ${cnames.join(', ')} instead of ${expectedCname}.`);
      }
    } catch {
      // Apex domains may use A/ALIAS records instead of CNAME
      try {
        const edgeIps = await dns.resolve4(expectedCname);
        const domainIps = await dns.resolve4(domainRecord.domain);
        if (domainIps.some((ip) => edgeIps.includes(ip))) {
          routingVerified = true;
        } else {
          details.push(`A record for ${domainRecord.domain} does not match ${expectedCname}.`);
        }
      } catch {
        details.push(`No matching CNAME or A routing record detected for ${domainRecord.domain}.`);
      }
    }
  } else {
    details.push(
      'Wildcard hosting domain (BASE_DOMAIN) is not configured yet on this server, so edge SSL routing cannot be activated.'
    );
  }

  if (txtVerified && routingVerified) {
    return {
      txtVerified: true,
      routingVerified: true,
      status: 'verified',
      sslStatus: 'active',
      message: 'Ownership TXT and routing DNS records verified.',
    };
  }

  if (txtVerified && !baseDomain) {
    return {
      txtVerified: true,
      routingVerified: false,
      status: 'pending',
      sslStatus: 'awaiting_edge_config',
      message:
        'TXT ownership verified. Configure BASE_DOMAIN and wildcard HTTPS edge routing (Cloudflare Worker / R2) to activate this domain.',
    };
  }

  return {
    txtVerified,
    routingVerified,
    status: details.length > 0 ? 'pending' : 'failed',
    sslStatus: 'pending',
    message: details.join(' '),
  };
}
