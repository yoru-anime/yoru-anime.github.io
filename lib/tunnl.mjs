// Published by https://tunnl.gg/docs.md; SSH always verifies this exact key.
export const TUNNL_HOST_KEY = 'proxy.tunnl.gg ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN3HFkIcqgWI6Sa1E31KiUbcfcrX/5MZl4LnaQnUYL8K';
export const TUNNL_HOST_FINGERPRINT = 'SHA256:5uQ6VobmUpY4wyMmm5jnAwFtt3aX06WYDDM4ER+2WUw';
export const TUNNL_LIFETIME_MS = 24 * 60 * 60_000;

export function tunnlSshArgs({ identity, knownHosts, bridgePort }) {
  if (!Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) throw new Error('Invalid tunnl.gg local port');
  return [
    '-F', 'none', '-T', '-p', '22',
    '-i', identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHosts}`,
    '-R', `80:127.0.0.1:${bridgePort}`, 'yoru@proxy.tunnl.gg', 'output=json',
  ];
}
