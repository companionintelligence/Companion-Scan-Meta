// Keep Vite, the test runner and the mock in sync on shared build hosts.
const configured = process.env.SCAN_TEST_PORT || '8000';
if (!/^\d+$/.test(configured) || Number(configured) < 1 || Number(configured) > 65535) {
  throw new Error('SCAN_TEST_PORT must be a TCP port number');
}
export const mockPort = Number(configured);
export const mockOrigin = 'http://127.0.0.1:' + mockPort;
