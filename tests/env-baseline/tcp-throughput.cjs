// Measure loopback TCP throughput on the runner. This is host networking, not guest HTTP.
const net = require('node:net');
const bytes = 32 * 1024 * 1024;
const server = net.createServer(socket => {
  let received = 0;
  socket.on('data', chunk => {
    received += chunk.length;
    if (received >= bytes) socket.end();
  });
});
server.listen(0, '127.0.0.1', () => {
  const started = Date.now();
  const socket = net.connect(server.address().port, '127.0.0.1', () => {
    const chunk = Buffer.alloc(64 * 1024, 7);
    let sent = 0;
    const write = () => {
      while (sent < bytes) {
        const n = Math.min(chunk.length, bytes - sent);
        sent += n;
        if (!socket.write(n === chunk.length ? chunk : chunk.subarray(0, n))) {
          socket.once('drain', write);
          return;
        }
      }
    };
    write();
  });
  socket.on('close', () => {
    const elapsedMs = Date.now() - started;
    const report = {bytes, elapsedMs, throughputMBps: bytes / (elapsedMs / 1000) / 1e6};
    console.log('GENESIS_ENV_TCP_PASSED', JSON.stringify(report));
    server.close();
  });
  socket.on('error', error => {
    console.error(error);
    process.exitCode = 1;
    server.close();
  });
});
