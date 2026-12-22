// Two browser sessions exchange ordered WebRTC messages and record latency.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '../..');
const peerHtml = fs.readFileSync(path.join(root, 'genesis-rtc/peer.html'));
const server = http.createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (req.url === '/genesis-rtc/peer.html') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(peerHtml);
  }
  res.writeHead(404);
  res.end();
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
      '--disable-hang-monitor',
    ],
  });
  try {
    const left = await browser.newPage();
    const right = await browser.newPage();
    await left.goto(origin + '/genesis-rtc/peer.html');
    await right.goto(origin + '/genesis-rtc/peer.html');
    const offer = await left.evaluate(async () => {
      window.pc = new RTCPeerConnection();
      window.channel = window.pc.createDataChannel('baseline', {ordered: true});
      window.opened = new Promise(resolve => { window.channel.onopen = resolve; });
      const offer = await window.pc.createOffer();
      await window.pc.setLocalDescription(offer);
      await new Promise(resolve => {
        if (window.pc.iceGatheringState === 'complete') return resolve();
        window.pc.onicegatheringstatechange = () => {
          if (window.pc.iceGatheringState === 'complete') resolve();
        };
      });
      return window.pc.localDescription;
    });
    const answer = await right.evaluate(async offer => {
      window.pc = new RTCPeerConnection();
      window.received = [];
      window.pc.ondatachannel = event => {
        window.channel = event.channel;
        window.channel.onmessage = message => {
          window.received.push(message.data);
          window.channel.send(message.data);
        };
      };
      await window.pc.setRemoteDescription(offer);
      const answer = await window.pc.createAnswer();
      await window.pc.setLocalDescription(answer);
      await new Promise(resolve => {
        if (window.pc.iceGatheringState === 'complete') return resolve();
        window.pc.onicegatheringstatechange = () => {
          if (window.pc.iceGatheringState === 'complete') resolve();
        };
      });
      return window.pc.localDescription;
    }, offer);
    await left.evaluate(async answer => {
      await window.pc.setRemoteDescription(answer);
      await window.opened;
    }, answer);
    const samples = [];
    const payload = 'x'.repeat(1024);
    const started = Date.now();
    for (let i = 0; i < 40; i++) {
      const ms = await left.evaluate(async payload => {
        const t0 = performance.now();
        const echoed = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('webrtc echo timeout')), 5000);
          window.channel.onmessage = event => {
            clearTimeout(timer);
            resolve(event.data);
          };
        });
        window.channel.send(payload);
        const data = await echoed;
        if (data !== payload) throw new Error('webrtc echo mismatch');
        return performance.now() - t0;
      }, payload);
      samples.push(ms);
    }
    const elapsedMs = Date.now() - started;
    samples.sort((a, b) => a - b);
    const report = {
      messages: samples.length,
      bytesEachWay: samples.length * payload.length,
      elapsedMs,
      latencyMsMin: samples[0],
      latencyMsMedian: samples[Math.floor(samples.length / 2)],
      latencyMsMax: samples[samples.length - 1],
      throughputMBps: (samples.length * payload.length * 2) / (elapsedMs / 1000) / 1e6,
    };
    console.log('GENESIS_ENV_WEBRTC_PASSED', JSON.stringify(report));
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
