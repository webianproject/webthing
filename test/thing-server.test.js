import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import https from 'node:https';
import WebSocket from 'ws';
import Thing from '../src/thing.js';
import ThingServer from '../src/thing-server.js';

describe('ThingServer', () => {
  const partialTD = {
    id: 'urn:example:test-lamp',
    title: 'Test Lamp',
    description: 'A test lamp',
    properties: {
      on: {
        type: 'boolean',
        title: 'On/Off',
        observable: true,
      },
      token: {
        type: 'string',
        writeOnly: true,
      },
    },
    actions: {
      blink: {
        title: 'Blink',
        synchronous: true,
      },
      fade: {
        title: 'Fade',
        synchronous: false,
      },
      cancel: {
        title: 'Cancel',
        synchronous: false,
      },
      fail: {
        title: 'Fail',
        synchronous: false,
      },
    },
    events: {
      overheated: {
        title: 'Overheated',
        data: { type: 'number' },
      },
      reset: {},
    },
  };

  let server;
  let baseUrl;
  let currentValue = true;
  let tokenValue = 'secret';
  let actionSignal;

  beforeEach(() => {
    currentValue = true;
    tokenValue = 'secret';
  });

  before(async () => {
    const thing = new Thing(partialTD);
    thing.setPropertyReadHandler('on', async () => currentValue);
    thing.setPropertyReadHandler('token', async () => 'secret');
    thing.setPropertyWriteHandler('on', async (value) => {
      currentValue = value;
    });
    thing.setPropertyWriteHandler('token', async (value) => {
      tokenValue = value;
    });
    thing.setActionInvokeHandler('blink', async (input) => input);
    thing.setActionInvokeHandler('fade', async (input) => input);
    thing.setActionInvokeHandler('fail', async () => {
      throw new Error('Action failure');
    });
    thing.setActionInvokeHandler(
      'cancel',
      async (_input, signal) =>
        new Promise((resolve) => {
          actionSignal = signal;
          signal.addEventListener('abort', resolve, { once: true });
        }),
    );
    server = new ThingServer(thing);
    server.start(0);
    await once(server.server, 'listening');
    const address = server.server.address();
    assert.ok(address && typeof address !== 'string');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(() => {
    server.stop();
  });

  describe('start()', () => {
    it('should serve HTTPS with the configured domain in the Thing Description', async () => {
      const certificate = readFileSync(
        new URL('./fixtures/localhost-cert.pem', import.meta.url),
      );
      const key = readFileSync(
        new URL('./fixtures/localhost-key.pem', import.meta.url),
      );
      const secureServer = new ThingServer(
        new Thing({
          title: 'Secure Thing',
          properties: { status: { type: 'string' } },
        }),
        {
          tls: { key, cert: certificate },
          domain: 'thing.example.com',
        },
      );

      secureServer.start(0);
      try {
        await once(secureServer.server, 'listening');
        const address = secureServer.server.address();
        assert.ok(address && typeof address !== 'string');

        const response = await new Promise((resolve, reject) => {
          const request = https.get(
            `https://localhost:${address.port}/`,
            // The test certificate is self-signed.
            { rejectUnauthorized: false },
            resolve,
          );
          request.on('error', reject);
        });
        const chunks = [];
        for await (const chunk of response) {
          chunks.push(chunk);
        }

        assert.equal(response.statusCode, 200);
        const td = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(td.base, 'https://thing.example.com/');
        assert.equal(
          td.properties.status.forms.find(
            ({ subprotocol }) => subprotocol === 'webthingprotocol',
          ).href,
          'wss://thing.example.com/',
        );

        const webSocket = new WebSocket(
          `wss://localhost:${address.port}/`,
          'webthingprotocol',
          { rejectUnauthorized: false },
        );
        await once(webSocket, 'open');
        assert.equal(webSocket.protocol, 'webthingprotocol');
        webSocket.close();
        await once(webSocket, 'close');
      } finally {
        secureServer.stop();
      }
    });

    it('should continue serving HTTP when TLS options are omitted', async () => {
      const httpServer = new ThingServer(new Thing({ title: 'HTTP Thing' }));
      httpServer.start(0);
      try {
        await once(httpServer.server, 'listening');
        const address = httpServer.server.address();
        assert.ok(address && typeof address !== 'string');
        const response = await fetch(`http://localhost:${address.port}/`);
        assert.equal(response.status, 200);
        assert.equal(
          (await response.json()).base,
          `http://localhost:${address.port}/`,
        );
      } finally {
        httpServer.stop();
      }
    });

    it('should reject incomplete TLS options', () => {
      assert.throws(
        () =>
          new ThingServer(new Thing({ title: 'Invalid TLS Thing' }), {
            tls: {},
          }),
        {
          name: 'TypeError',
          message:
            'TLS options must include a private key and certificate or a PFX bundle',
        },
      );
    });
  });

  describe('GET /', () => {
    it('should return the Thing Description', async () => {
      const response = await fetch(baseUrl + '/');
      assert.strictEqual(response.status, 200);
      const td = await response.json();
      assert.strictEqual(td.title, 'Test Lamp');
      assert.equal(td.id, 'urn:example:test-lamp');
      assert.equal(td['@context'], 'https://www.w3.org/2022/wot/td/v1.1');
      assert.deepEqual(td.forms.find(({ href }) => href === 'properties').op, [
        'readallproperties',
        'writemultipleproperties',
      ]);
      assert.deepEqual(
        td.properties.on.forms.find(({ subprotocol }) => subprotocol === 'sse'),
        {
          href: 'properties/on',
          op: ['observeproperty', 'unobserveproperty'],
          contentType: 'application/json',
          subprotocol: 'sse',
        },
      );
      assert.equal(
        td.properties.token.forms.some(
          ({ subprotocol }) => subprotocol === 'sse',
        ),
        false,
      );
      assert.equal(
        td.properties.on.forms.find(
          ({ subprotocol }) => subprotocol === 'webthingprotocol',
        ).href,
        `ws://127.0.0.1:${new URL(baseUrl).port}/`,
      );
      assert.deepEqual(
        td.actions.blink.forms.find(
          ({ subprotocol }) => subprotocol === 'webthingprotocol',
        ).op,
        ['invokeaction', 'queryaction', 'cancelaction'],
      );
      assert.deepEqual(td.securityDefinitions, {
        nosec_sc: { scheme: 'nosec' },
      });
      assert.equal(td.security, 'nosec_sc');
    });
  });

  describe('WebSocket connection', () => {
    it('should accept connections using the Web Thing Protocol subprotocol', async () => {
      const webSocketUrl = baseUrl.replace('http:', 'ws:');
      const webSocket = new WebSocket(webSocketUrl, 'webthingprotocol');

      try {
        await once(webSocket, 'open');
        assert.equal(webSocket.protocol, 'webthingprotocol');
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should accept connections that do not request a subprotocol', async () => {
      const webSocket = new WebSocket(baseUrl.replace('http:', 'ws:'));

      await once(webSocket, 'open');
      assert.equal(webSocket.protocol, '');
      webSocket.close();
      await once(webSocket, 'close');
    });

    it('should close connections without a WebSocket route after upgrade', async () => {
      const webSocket = new WebSocket(
        `${baseUrl.replace('http:', 'ws:')}/not-root`,
        'webthingprotocol',
      );
      const closed = once(webSocket, 'close');

      await once(webSocket, 'open');
      await closed;
    });

    it('should not negotiate an unsupported subprotocol', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'unsupported-protocol',
      );

      const [error] = await once(webSocket, 'error');
      assert.match(error.message, /Server sent no subprotocol/);
    });
  });

  describe('Web Thing Protocol readproperty', () => {
    it('should handle requests when the client omits the subprotocol', async () => {
      const webSocket = new WebSocket(baseUrl.replace('http:', 'ws:'));

      try {
        await once(webSocket, 'open');
        assert.equal(webSocket.protocol, '');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: 'c370da58-69ae-4e83-bb5a-ac6cfb2fed54',
            messageType: 'request',
            operation: 'readproperty',
            name: 'on',
          }),
        );

        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(response.operation, 'readproperty');
        assert.equal(response.name, 'on');
        assert.equal(response.value, true);
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should return the property value and correlate the response', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: 'c370da58-69ae-4e83-bb5a-ac6cfb2fed54',
            messageType: 'request',
            operation: 'readproperty',
            name: 'on',
            correlationID: '5afb752f-8be0-4a3c-8108-1327a6009cbd',
          }),
        );

        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(response.thingID, 'urn:example:test-lamp');
        assert.match(
          response.messageID,
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        assert.equal(response.messageType, 'response');
        assert.equal(response.operation, 'readproperty');
        assert.equal(response.name, 'on');
        assert.equal(response.value, true);
        assert.equal(
          response.correlationID,
          '5afb752f-8be0-4a3c-8108-1327a6009cbd',
        );
        assert.ok(Number.isFinite(Date.parse(response.timestamp)));
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should return not found and bad request errors for unreadable properties', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        for (const [name, status, errorType] of [
          [
            'missing',
            404,
            'https://w3c.github.io/web-thing-protocol/errors#404',
          ],
          ['token', 400, 'https://w3c.github.io/web-thing-protocol/errors#400'],
        ]) {
          const responseEvent = once(webSocket, 'message');
          webSocket.send(
            JSON.stringify({
              thingID: 'urn:example:test-lamp',
              messageID: 'c370da58-69ae-4e83-bb5a-ac6cfb2fed54',
              messageType: 'request',
              operation: 'readproperty',
              name,
            }),
          );
          const [data] = await responseEvent;
          const response = JSON.parse(data.toString());
          assert.equal(response.operation, 'readproperty');
          assert.equal(response.name, name);
          assert.equal(response.error.status, status);
          assert.equal(response.error.type, errorType);
        }
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should return an internal error when a property read fails', async () => {
      server.thing.setPropertyReadHandler('on', async () => {
        throw new Error('device unavailable');
      });
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: 'c370da58-69ae-4e83-bb5a-ac6cfb2fed54',
            messageType: 'request',
            operation: 'readproperty',
            name: 'on',
          }),
        );
        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(response.error.status, 500);
        assert.equal(
          response.error.type,
          'https://w3c.github.io/web-thing-protocol/errors#500',
        );
        assert.equal(response.name, 'on');
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
        server.thing.setPropertyReadHandler('on', async () => currentValue);
      }
    });

    it('should use the Thing Description URL as thingID when no id is defined', async () => {
      const thing = new Thing({
        title: 'Thing Without an ID',
        properties: { status: { type: 'string' } },
      });
      thing.setPropertyReadHandler('status', async () => 'ready');
      const idlessServer = new ThingServer(thing);
      idlessServer.start(0);

      try {
        await once(idlessServer.server, 'listening');
        const address = idlessServer.server.address();
        assert.ok(address && typeof address !== 'string');
        const thingUrl = `http://127.0.0.1:${address.port}/`;
        const tdResponse = await fetch(thingUrl);
        assert.equal((await tdResponse.json()).id, thingUrl);
        const webSocket = new WebSocket(
          thingUrl.replace('http:', 'ws:'),
          'webthingprotocol',
        );

        try {
          await once(webSocket, 'open');
          const responseEvent = once(webSocket, 'message');
          webSocket.send(
            JSON.stringify({
              thingID: thingUrl,
              messageID: 'c370da58-69ae-4e83-bb5a-ac6cfb2fed54',
              messageType: 'request',
              operation: 'readproperty',
              name: 'status',
            }),
          );
          const [data] = await responseEvent;
          const response = JSON.parse(data.toString());
          assert.equal(response.thingID, thingUrl);
          assert.equal(response.value, 'ready');
        } finally {
          webSocket.close();
          await once(webSocket, 'close');
        }
      } finally {
        idlessServer.stop();
      }
    });
  });

  describe('Web Thing Protocol writeproperty', () => {
    it('should write the property and return a correlated response', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: '97d22676-6d45-4435-aef5-dd87467a0c44',
            messageType: 'request',
            operation: 'writeproperty',
            name: 'on',
            value: false,
            correlationID: 'f6cf46a8-9c96-437e-8b53-925b7679a990',
          }),
        );

        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(currentValue, false);
        assert.equal(response.thingID, 'urn:example:test-lamp');
        assert.match(
          response.messageID,
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        assert.equal(response.messageType, 'response');
        assert.equal(response.operation, 'writeproperty');
        assert.equal(response.name, 'on');
        assert.equal(response.value, false);
        assert.equal(
          response.correlationID,
          'f6cf46a8-9c96-437e-8b53-925b7679a990',
        );
        assert.ok(Number.isFinite(Date.parse(response.timestamp)));
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should omit the value when writing to a write-only property', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: '97d22676-6d45-4435-aef5-dd87467a0c44',
            messageType: 'request',
            operation: 'writeproperty',
            name: 'token',
            value: 'updated secret',
          }),
        );

        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(tokenValue, 'updated secret');
        assert.equal(response.operation, 'writeproperty');
        assert.equal(response.name, 'token');
        assert.equal(Object.hasOwn(response, 'value'), false);
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should return not found and bad request errors', async () => {
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        for (const [request, status] of [
          [{ name: 'missing', value: true }, 404],
          [{ name: 'on', value: 'invalid' }, 400],
          [{ name: 'on' }, 400],
        ]) {
          const responseEvent = once(webSocket, 'message');
          webSocket.send(
            JSON.stringify({
              thingID: 'urn:example:test-lamp',
              messageID: '97d22676-6d45-4435-aef5-dd87467a0c44',
              messageType: 'request',
              operation: 'writeproperty',
              ...request,
            }),
          );
          const [data] = await responseEvent;
          const response = JSON.parse(data.toString());
          assert.equal(response.operation, 'writeproperty');
          assert.equal(response.error.status, status);
          assert.equal(
            response.error.type,
            `https://w3c.github.io/web-thing-protocol/errors#${status}`,
          );
        }
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
      }
    });

    it('should reject writes to read-only properties', async () => {
      const readOnlyThing = new Thing({
        title: 'Read-only Thing',
        properties: { locked: { type: 'boolean', readOnly: true } },
      });
      let written = false;
      readOnlyThing.setPropertyWriteHandler('locked', async () => {
        written = true;
      });
      const readOnlyServer = new ThingServer(readOnlyThing);
      readOnlyServer.start(0);

      try {
        await once(readOnlyServer.server, 'listening');
        const address = readOnlyServer.server.address();
        assert.ok(address && typeof address !== 'string');
        const webSocket = new WebSocket(
          `ws://127.0.0.1:${address.port}/`,
          'webthingprotocol',
        );

        try {
          await once(webSocket, 'open');
          const responseEvent = once(webSocket, 'message');
          webSocket.send(
            JSON.stringify({
              thingID: 'urn:example:read-only-thing',
              messageID: '97d22676-6d45-4435-aef5-dd87467a0c44',
              messageType: 'request',
              operation: 'writeproperty',
              name: 'locked',
              value: true,
            }),
          );
          const [data] = await responseEvent;
          const response = JSON.parse(data.toString());
          assert.equal(response.error.status, 400);
          assert.equal(written, false);
        } finally {
          webSocket.close();
          await once(webSocket, 'close');
        }
      } finally {
        readOnlyServer.stop();
      }
    });

    it('should return an internal error when a property write fails', async () => {
      server.thing.setPropertyWriteHandler('on', async () => {
        throw new Error('device unavailable');
      });
      const webSocket = new WebSocket(
        baseUrl.replace('http:', 'ws:'),
        'webthingprotocol',
      );

      try {
        await once(webSocket, 'open');
        const responseEvent = once(webSocket, 'message');
        webSocket.send(
          JSON.stringify({
            thingID: 'urn:example:test-lamp',
            messageID: '97d22676-6d45-4435-aef5-dd87467a0c44',
            messageType: 'request',
            operation: 'writeproperty',
            name: 'on',
            value: false,
          }),
        );
        const [data] = await responseEvent;
        const response = JSON.parse(data.toString());
        assert.equal(response.error.status, 500);
        assert.equal(
          response.error.type,
          'https://w3c.github.io/web-thing-protocol/errors#500',
        );
        assert.equal(response.name, 'on');
      } finally {
        webSocket.close();
        await once(webSocket, 'close');
        server.thing.setPropertyWriteHandler('on', async (value) => {
          currentValue = value;
        });
      }
    });
  });

  describe('GET /properties/:name', () => {
    it('should return the property value', async () => {
      const response = await fetch(baseUrl + '/properties/on');
      assert.strictEqual(response.status, 200);
      const value = await response.json();
      assert.strictEqual(value, true);
    });
  });

  describe('GET /properties/:invalidname', () => {
    it('should return 404 for an invalid property name', async () => {
      const response = await fetch(baseUrl + '/properties/foo');
      assert.strictEqual(response.status, 404);
    });
  });

  describe('GET /properties/:name (SSE)', () => {
    it('should read the property when both JSON and SSE are acceptable', async () => {
      for (const accept of ['text/event-stream, application/json', '*/*']) {
        const response = await fetch(baseUrl + '/properties/on', {
          headers: { Accept: accept },
        });

        assert.equal(response.status, 200);
        assert.match(
          response.headers.get('content-type'),
          /^application\/json/,
        );
        assert.equal(await response.json(), true);
      }
    });

    it('should stream property changes as named JSON events', async () => {
      const response = await fetch(baseUrl + '/properties/on', {
        headers: { Accept: 'text/event-stream' },
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      assert.equal(response.headers.get('cache-control'), 'no-cache');

      const reader = response.body.getReader();
      const nextEvent = reader.read();
      const writeResponse = await fetch(baseUrl + '/properties/on', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(false),
      });
      assert.equal(writeResponse.status, 204);

      const { value, done } = await nextEvent;
      assert.equal(done, false);
      const event = new TextDecoder().decode(value);
      assert.match(event, /^event: on\ndata: false\nid: .+\n\n$/);
      assert.match(
        event.match(/^id: (.+)$/m)[1],
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
      );

      const nextEventRead = reader.read();
      currentValue = true;
      await server.thing.emitPropertyChange('on');
      const { value: nextValue, done: nextDone } = await nextEventRead;
      assert.equal(nextDone, false);
      const nextEventText = new TextDecoder().decode(nextValue);
      assert.match(nextEventText, /^event: on\ndata: true\nid: .+\n\n$/);
      assert.notEqual(
        nextEventText.match(/^id: (.+)$/m)[1],
        event.match(/^id: (.+)$/m)[1],
      );
      await reader.cancel();
    });

    it('should return 406 for properties that cannot be observed', async () => {
      const unobservableServer = new ThingServer(
        new Thing({
          title: 'Unobservable Thing',
          properties: {
            status: { type: 'string' },
            token: { type: 'string', writeOnly: true, observable: true },
          },
        }),
      );
      await new Promise((resolve) => {
        unobservableServer.server = unobservableServer.app.listen(0, resolve);
      });

      try {
        const url = `http://localhost:${unobservableServer.server.address().port}/properties`;
        const headers = { Accept: 'text/event-stream' };
        const unknownResponse = await fetch(`${url}/missing`, { headers });
        const nonObservableResponse = await fetch(`${url}/status`, { headers });
        const writeOnlyResponse = await fetch(`${url}/token`, { headers });

        assert.equal(unknownResponse.status, 404);
        assert.equal(nonObservableResponse.status, 406);
        assert.equal(writeOnlyResponse.status, 406);
      } finally {
        unobservableServer.stop();
      }
    });
  });

  describe('PUT /properties/:name', () => {
    it('should update the property value when the property exists', async () => {
      const response = await fetch(baseUrl + '/properties/on', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(false),
      });

      assert.strictEqual(response.status, 204);
      assert.strictEqual(currentValue, false);
    });
  });

  describe('PUT /properties/:invalidname', () => {
    it('should return 404 when the property does not exist', async () => {
      const response = await fetch(baseUrl + '/properties/foo', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(true),
      });

      assert.strictEqual(response.status, 404);
    });
  });

  describe('GET /properties', () => {
    it('should return all readable property values', async () => {
      const response = await fetch(baseUrl + '/properties');
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { on: true });
    });

    it('should return 500 if a readable property cannot be read', async () => {
      const failingThing = new Thing({
        title: 'Failing Thing',
        properties: { unavailable: { type: 'string' } },
      });
      const failingServer = new ThingServer(failingThing);
      await new Promise((resolve) => {
        failingServer.server = failingServer.app.listen(0, resolve);
      });

      try {
        const port = failingServer.server.address().port;
        const response = await fetch(`http://localhost:${port}/properties`);
        assert.equal(response.status, 500);
      } finally {
        failingServer.stop();
      }
    });

    it('should return 404 when the Thing has no properties', async () => {
      const emptyServer = new ThingServer(
        new Thing({ title: 'No Properties' }),
      );
      await new Promise((resolve) => {
        emptyServer.server = emptyServer.app.listen(0, resolve);
      });

      try {
        const port = emptyServer.server.address().port;
        const response = await fetch(`http://localhost:${port}/properties`);
        assert.equal(response.status, 404);
      } finally {
        emptyServer.stop();
      }
    });
  });

  describe('GET /properties (SSE)', () => {
    it('should stream changes to all observable properties as named JSON events', async () => {
      const response = await fetch(baseUrl + '/properties', {
        headers: { Accept: 'text/event-stream' },
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      assert.equal(response.headers.get('cache-control'), 'no-cache');

      const reader = response.body.getReader();
      const nextEvent = reader.read();
      await server.thing.emitPropertyChange('on', false);

      const { value, done } = await nextEvent;
      assert.equal(done, false);
      const event = new TextDecoder().decode(value);
      assert.match(event, /^event: on\ndata: false\nid: .+\n\n$/);
      await reader.cancel();
    });

    it('should return 406 when no readable property is observable', async () => {
      const unobservableServer = new ThingServer(
        new Thing({
          title: 'Unobservable Thing',
          properties: {
            status: { type: 'string' },
            token: { type: 'string', writeOnly: true, observable: true },
          },
        }),
      );
      await new Promise((resolve) => {
        unobservableServer.server = unobservableServer.app.listen(0, resolve);
      });

      try {
        const response = await fetch(
          `http://localhost:${unobservableServer.server.address().port}/properties`,
          { headers: { Accept: 'text/event-stream' } },
        );
        assert.equal(response.status, 406);
      } finally {
        unobservableServer.stop();
      }
    });

    it('should return 404 when the Thing has no properties', async () => {
      const emptyServer = new ThingServer(
        new Thing({ title: 'No Properties' }),
      );
      await new Promise((resolve) => {
        emptyServer.server = emptyServer.app.listen(0, resolve);
      });

      try {
        const response = await fetch(
          `http://localhost:${emptyServer.server.address().port}/properties`,
          { headers: { Accept: 'text/event-stream' } },
        );
        assert.equal(response.status, 404);
      } finally {
        emptyServer.stop();
      }
    });
  });

  describe('PUT /properties', () => {
    it('should write multiple writable properties and reject invalid requests', async () => {
      const writtenValues = {};
      const multiPropertyThing = new Thing({
        title: 'Multiple Properties',
        properties: {
          on: { type: 'boolean' },
          level: { type: 'number' },
          locked: { type: 'boolean', readOnly: true },
        },
      });
      multiPropertyThing.setPropertyWriteHandler('on', async (value) => {
        writtenValues.on = value;
      });
      multiPropertyThing.setPropertyWriteHandler('level', async (value) => {
        writtenValues.level = value;
      });
      const multiPropertyServer = new ThingServer(multiPropertyThing);
      await new Promise((resolve) => {
        multiPropertyServer.server = multiPropertyServer.app.listen(0, resolve);
      });

      try {
        const url = `http://localhost:${multiPropertyServer.server.address().port}/properties`;
        const options = {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
        };
        let response = await fetch(url, {
          ...options,
          body: JSON.stringify({ on: true, level: 50 }),
        });
        assert.equal(response.status, 204);
        assert.deepEqual(writtenValues, { on: true, level: 50 });

        response = await fetch(url, {
          ...options,
          body: JSON.stringify({ on: false, missing: 1 }),
        });
        assert.equal(response.status, 404);
        assert.deepEqual(writtenValues, { on: true, level: 50 });

        response = await fetch(url, {
          ...options,
          body: JSON.stringify({ locked: true }),
        });
        assert.equal(response.status, 400);

        response = await fetch(url, {
          ...options,
          body: JSON.stringify([]),
        });
        assert.equal(response.status, 400);
      } finally {
        multiPropertyServer.stop();
      }
    });
  });

  describe('GET /actions', () => {
    it('should return action request statuses grouped newest first', async () => {
      const firstInvocation = await fetch(baseUrl + '/actions/fade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: 25 }),
      });
      const firstStatus = await firstInvocation.json();

      const secondInvocation = await fetch(baseUrl + '/actions/fade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: 50 }),
      });
      const secondStatus = await secondInvocation.json();

      const response = await fetch(baseUrl + '/actions');
      assert.equal(response.status, 200);
      const statuses = await response.json();
      assert.deepEqual(Object.keys(statuses).sort(), [
        'blink',
        'cancel',
        'fade',
        'fail',
      ]);
      assert.deepEqual(statuses.blink, []);
      assert.deepEqual(statuses.cancel, []);
      assert.deepEqual(statuses.fail, []);
      assert.deepEqual(
        statuses.fade.map(({ href }) => href),
        [secondStatus.href, firstStatus.href],
      );
      assert.ok(
        Date.parse(statuses.fade[0].timeRequested) >=
          Date.parse(statuses.fade[1].timeRequested),
      );
    });

    it('should return 404 when the Thing has no actions', async () => {
      const emptyThingServer = new ThingServer(
        new Thing({ title: 'No Actions' }),
      );
      await new Promise((resolve) => {
        emptyThingServer.server = emptyThingServer.app.listen(0, resolve);
      });

      try {
        const port = emptyThingServer.server.address().port;
        const emptyBaseUrl = `http://localhost:${port}`;
        const tdResponse = await fetch(emptyBaseUrl + '/');
        const td = await tdResponse.json();
        assert.equal(td.actions, undefined);
        assert.equal(td.forms, undefined);

        const response = await fetch(emptyBaseUrl + '/actions');
        assert.equal(response.status, 404);
      } finally {
        emptyThingServer.stop();
      }
    });
  });

  describe('POST /actions/:name', () => {
    it('should invoke the action and return its output', async () => {
      const input = { duration: 3 };
      const response = await fetch(baseUrl + '/actions/blink', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      });

      assert.strictEqual(response.status, 200);
      assert.deepEqual(await response.json(), input);
    });
  });

  describe('POST /actions/:invalidname', () => {
    it('should return 404 when the action does not exist', async () => {
      const response = await fetch(baseUrl + '/actions/foo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      assert.strictEqual(response.status, 404);
    });
  });

  describe('Asynchronous actions', () => {
    it('should return an ActionStatus and allow querying its result', async () => {
      const input = { level: 50 };
      const response = await fetch(baseUrl + '/actions/fade', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      });

      assert.equal(response.status, 201);
      const status = await response.json();
      assert.equal(status.status, 'pending');
      assert.match(status.href, /^\/actions\/fade\/[0-9a-f-]+$/);
      assert.equal(response.headers.get('location'), status.href);
      assert.equal(typeof status.timeRequested, 'string');

      const queryResponse = await fetch(baseUrl + status.href);
      assert.equal(queryResponse.status, 200);
      const queriedStatus = await queryResponse.json();
      assert.equal(queriedStatus.status, 'completed');
      assert.deepEqual(queriedStatus.output, input);
      assert.equal(typeof queriedStatus.timeEnded, 'string');
    });

    it('should cancel an action and remove its status resource', async () => {
      const response = await fetch(baseUrl + '/actions/cancel', {
        method: 'POST',
      });
      assert.equal(response.status, 201);
      const status = await response.json();

      const cancelResponse = await fetch(baseUrl + status.href, {
        method: 'DELETE',
      });
      assert.equal(cancelResponse.status, 204);
      assert.equal(actionSignal.aborted, true);

      const queryResponse = await fetch(baseUrl + status.href);
      assert.equal(queryResponse.status, 404);
    });

    it('should return 404 for an unknown action status resource', async () => {
      const response = await fetch(
        baseUrl + '/actions/fade/00000000-0000-0000-0000-000000000000',
      );
      assert.equal(response.status, 404);
    });

    it('should return 404 when cancelling an unknown action request', async () => {
      const response = await fetch(
        baseUrl + '/actions/fade/00000000-0000-0000-0000-000000000000',
        { method: 'DELETE' },
      );
      assert.equal(response.status, 404);
    });

    it('should expose asynchronous handler failures in the status resource', async () => {
      const response = await fetch(baseUrl + '/actions/fail', {
        method: 'POST',
      });
      assert.equal(response.status, 201);
      const status = await response.json();

      const queryResponse = await fetch(baseUrl + status.href);
      assert.equal(queryResponse.status, 200);
      const failedStatus = await queryResponse.json();
      assert.equal(failedStatus.status, 'failed');
      assert.deepEqual(failedStatus.error, {
        title: 'Action failed',
        detail: 'Action failure',
      });
      assert.equal(typeof failedStatus.timeEnded, 'string');

      const cancelResponse = await fetch(baseUrl + status.href, {
        method: 'DELETE',
      });
      assert.equal(cancelResponse.status, 409);
    });
  });

  describe('GET /events/:name (SSE)', () => {
    it('should stream named event data as JSON and stop on disconnect', async () => {
      const response = await fetch(baseUrl + '/events/overheated', {
        headers: { Accept: 'text/event-stream' },
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      assert.equal(response.headers.get('cache-control'), 'no-cache');

      const reader = response.body.getReader();
      const nextEvent = reader.read();
      server.thing.emitEvent('overheated', 90);
      const { value, done } = await nextEvent;
      assert.equal(done, false);
      assert.match(
        new TextDecoder().decode(value),
        /^event: overheated\ndata: 90\nid: .+\n\n$/,
      );
      await reader.cancel();
    });

    it('should omit data for events without a payload', async () => {
      const response = await fetch(baseUrl + '/events/reset', {
        headers: { Accept: 'text/event-stream' },
      });
      const reader = response.body.getReader();
      const nextEvent = reader.read();
      server.thing.emitEvent('reset');
      const { value } = await nextEvent;

      assert.match(
        new TextDecoder().decode(value),
        /^event: reset\nid: .+\n\n$/,
      );
      await reader.cancel();
    });

    it('should reject unknown events and requests without SSE Accept', async () => {
      const unknownResponse = await fetch(baseUrl + '/events/missing', {
        headers: { Accept: 'text/event-stream' },
      });
      const unsupportedResponse = await fetch(baseUrl + '/events/overheated', {
        headers: { Accept: 'application/json' },
      });

      assert.equal(unknownResponse.status, 404);
      assert.equal(unsupportedResponse.status, 406);
    });
  });

  describe('GET /events (SSE)', () => {
    it('should stream all named events and stop on disconnect', async () => {
      const response = await fetch(baseUrl + '/events', {
        headers: { Accept: 'text/event-stream' },
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      assert.equal(response.headers.get('cache-control'), 'no-cache');

      const reader = response.body.getReader();
      const nextEvent = reader.read();
      server.thing.emitEvent('overheated', 90);
      const { value, done } = await nextEvent;
      assert.equal(done, false);
      assert.match(
        new TextDecoder().decode(value),
        /^event: overheated\ndata: 90\nid: .+\n\n$/,
      );

      const nextEventWithoutData = reader.read();
      server.thing.emitEvent('reset');
      const { value: resetValue, done: resetDone } = await nextEventWithoutData;
      assert.equal(resetDone, false);
      assert.match(
        new TextDecoder().decode(resetValue),
        /^event: reset\nid: .+\n\n$/,
      );

      await reader.cancel();
    });

    it('should reject requests without SSE Accept', async () => {
      const response = await fetch(baseUrl + '/events', {
        headers: { Accept: 'application/json' },
      });

      assert.equal(response.status, 406);
    });
  });
});
