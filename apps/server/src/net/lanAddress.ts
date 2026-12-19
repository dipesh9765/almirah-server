import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/**
 * The laptop's IPv4 address the phone should use: the one the OS would route outwards with.
 * Connecting a UDP socket sends no packets; it only picks the interface, skipping VPN/WSL/VirtualBox
 * adapters that a "first interface" guess would often hit.
 */
export async function lanAddress(): Promise<string> {
  try {
    return await routedAddress();
  } catch {
    // No default route (offline): any real IPv4 is better than nothing.
    const candidates = Object.values(networkInterfaces())
      .flat()
      .filter((a) => a?.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
    return candidates[0]?.address ?? '127.0.0.1';
  }
}

function routedAddress(): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', (err) => {
      socket.close();
      reject(err);
    });
    socket.connect(53, '8.8.8.8', () => {
      const { address } = socket.address();
      socket.close();
      resolve(address);
    });
  });
}
