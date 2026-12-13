import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { Forwarder } from '../src/resolver/forwarder.ts';
import { encodeQuery, encodeResponse, parseQuery, readHeader, readQuestion } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { createLogger } from '../src/util/log.ts';
import { RR_TYPE } from '../src/dns/constants.ts';

const logger = createLogger('error');
const query = encodeQuery('www.example.test', RR_TYPE.A, { id: 0x1111 });

/**
 * A fake upstream that lets each test decide how to answer. Returns the port.
 */
async function fakeUpstream(
  onQuery: (message: Buffer, remote: dgram.RemoteInfo, socket: dgram.Socket) => void,
): Promise<dgram.Socket> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.on('message', (message, remote) => onQuery(message, remote, socket));
    socket.bind(0, '127.0.0.1', () => resolve(socket));
  });
}

function portOf(socket: dgram.Socket): number {
  return (socket.address() as { port: number }).port;
}

function answerFor(message: Buffer, address = '6.6.6.6'): { id: number; response: Buffer } {
  const parsed = parseQuery(message);
  return {
    id: parsed.header.id,
    response: encodeResponse({
      id: parsed.header.id,
      aa: true,
      rd: true,
      question: parsed.question,
      answers: [{ name: parsed.question.name, ttl: 60, data: { kind: 'A', address } }],
    }),
  };
}

let wrongIdUpstream: dgram.Socket;
let spoofUpstream: dgram.Socket;
let goodUpstream: dgram.Socket;

before(async () => {
  wrongIdUpstream = await fakeUpstream((message, remote, socket) => {
    const parsed = parseQuery(message);
    const response = encodeResponse({
      id: (parsed.header.id ^ 0xffff) & 0xffff, // deliberately wrong ID
      aa: true,
      rd: true,
      question: parsed.question,
      answers: [{ name: parsed.question.name, ttl: 60, data: { kind: 'A', address: '6.6.6.6' } }],
    });
    socket.send(response, remote.port, remote.address);
  });

  spoofUpstream = await fakeUpstream((message, remote) => {
    const { response } = answerFor(message, '7.7.7.7');
    // Send the valid-looking answer from a *different* socket/port.
    const attacker = dgram.createSocket('udp4');
    attacker.send(response, remote.port, remote.address, () => attacker.close());
  });

  goodUpstream = await fakeUpstream((message, remote, socket) => {
    const { response } = answerFor(message, '8.8.8.8');
    socket.send(response, remote.port, remote.address);
  });
});

after(() => {
  wrongIdUpstream.close();
  spoofUpstream.close();
  goodUpstream.close();
});

test('upstream response with the wrong transaction ID is ignored', async () => {
  const forwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: portOf(wrongIdUpstream) }],
    logger,
    timeoutMs: 300,
  });
  assert.equal(await forwarder.forward(query), null);
});

test('response from a different source port is ignored (connected UDP socket)', async () => {
  const forwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: portOf(spoofUpstream) }],
    logger,
    timeoutMs: 300,
  });
  assert.equal(await forwarder.forward(query), null);
});

test('a valid upstream response is accepted and the client ID is restored', async () => {
  const forwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: portOf(goodUpstream) }],
    logger,
    timeoutMs: 300,
  });
  const response = await forwarder.forward(query);
  assert.ok(response);
  const reader = new Reader(response);
  assert.equal(readHeader(reader).id, 0x1111);
  assert.equal(readQuestion(reader).name.toLowerCase(), 'www.example.test');
});
