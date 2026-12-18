import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Thing from '../src/thing.js';
import ValidationError from '../src/validation-error.js';

describe('Thing', () => {
  const partialTD = {
    title: 'Test Thing',
    description: 'A thing for testing',
    properties: {
      on: {
        type: 'boolean',
        title: 'On/Off',
        observable: true,
      },
    },
    actions: {
      blink: {
        title: 'Blink',
        input: {
          type: 'object',
          properties: {
            count: { type: 'integer' },
          },
        },
      },
    },
    events: {
      overheated: {
        title: 'Overheated',
        data: { type: 'number' },
      },
    },
  };

  describe('constructor', () => {
    it('should parse and populate mandatory members of the Thing', () => {
      const thing = new Thing(partialTD);
      assert.equal(thing.context, 'https://www.w3.org/2022/wot/td/v1.1');
      assert.equal(thing.title, partialTD.title);
      assert.deepEqual(thing.securityDefinitions, {
        nosec_sc: { scheme: 'nosec' },
      });
      it('should reject the default security scheme when it is not defined', () => {
        assert.throws(
          () =>
            new Thing({
              ...partialTD,
              securityDefinitions: { basic_sc: { scheme: 'basic' } },
            }),
          (error) =>
            error instanceof ValidationError &&
            error.validationErrors.some(({ field }) => field === 'security'),
        );
      });
      assert.equal(thing.security, 'nosec_sc');
    });

    it('should preserve valid security definitions', () => {
      const securityDefinitions = {
        basic_sc: {
          scheme: 'basic',
          description: 'Basic authentication',
          descriptions: { en: 'Basic authentication' },
        },
      };
      const thing = new Thing({
        ...partialTD,
        securityDefinitions,
        security: 'basic_sc',
      });

      assert.deepEqual(thing.securityDefinitions, securityDefinitions);
    });

    it('should parse and preserve a security scheme array', () => {
      const security = ['basic_sc', 'bearer_sc'];
      const thing = new Thing({
        ...partialTD,
        securityDefinitions: {
          basic_sc: { scheme: 'basic' },
          bearer_sc: { scheme: 'bearer' },
        },
        security,
      });

      assert.deepEqual(thing.security, security);
    });

    it('should parse and preserve a valid ID', () => {
      const id = 'urn:example:test-thing';
      const thing = new Thing({ ...partialTD, id });

      assert.equal(thing.id, id);
      assert.equal(thing.getThingDescription().id, id);
    });

    it('should reject invalid ID values', () => {
      for (const id of [null, 42, '', 'not a URI']) {
        assert.throws(
          () => new Thing({ ...partialTD, id }),
          (error) =>
            error instanceof ValidationError &&
            error.validationErrors.some(({ field }) => field === 'id'),
        );
      }
    });

    it('should reject invalid security definitions', () => {
      for (const [securityDefinitions, expectedField] of [
        [null, 'securityDefinitions'],
        [[], 'securityDefinitions'],
        [{ invalid: null }, 'securityDefinitions.invalid'],
        [{ invalid: {} }, 'securityDefinitions.invalid.scheme'],
        [{ invalid: { scheme: 42 } }, 'securityDefinitions.invalid.scheme'],
        [
          { invalid: { scheme: 'basic', descriptions: { en: 42 } } },
          'securityDefinitions.invalid.descriptions',
        ],
      ]) {
        assert.throws(
          () => new Thing({ ...partialTD, securityDefinitions }),
          (error) =>
            error instanceof ValidationError &&
            error.validationErrors.some(({ field }) => field === expectedField),
        );
      }
    });

    it('should reject invalid or undefined security scheme references', () => {
      for (const [security, expectedField] of [
        [null, 'security'],
        [42, 'security'],
        ['', 'security'],
        [[], 'security'],
        [['basic_sc', ''], 'security.1'],
        [['missing_sc'], 'security.0'],
      ]) {
        assert.throws(
          () =>
            new Thing({
              ...partialTD,
              securityDefinitions: { basic_sc: { scheme: 'basic' } },
              security,
            }),
          (error) =>
            error instanceof ValidationError &&
            error.validationErrors.some(({ field }) => field === expectedField),
        );
      }
    });

    it('should reject the default security scheme when it is not defined', () => {
      assert.throws(
        () =>
          new Thing({
            ...partialTD,
            securityDefinitions: { basic_sc: { scheme: 'basic' } },
          }),
        (error) =>
          error instanceof ValidationError &&
          error.validationErrors.some(({ field }) => field === 'security'),
      );
    });
  });

  describe('getThingDescription', () => {
    it('should use the Thing Description URL as the ID without a partial TD ID', () => {
      const thing = new Thing({ title: 'Test Thing' });

      assert.equal(
        thing.getThingDescription('example.com:80', 'http').id,
        'http://example.com/',
      );
      assert.equal(
        thing.getThingDescription('example.com:443', 'https').id,
        'https://example.com/',
      );
    });

    it('should return the Thing Description', () => {
      const thing = new Thing(partialTD);
      const td = thing.getThingDescription();
      assert.deepEqual(td, {
        '@context': 'https://www.w3.org/2022/wot/td/v1.1',
        title: 'Test Thing',
        securityDefinitions: { nosec_sc: { scheme: 'nosec' } },
        security: 'nosec_sc',
        properties: {
          on: {
            observable: true,
            forms: [
              {
                href: 'properties/on',
                op: ['readproperty', 'writeproperty'],
              },
              {
                href: 'properties/on',
                op: ['observeproperty', 'unobserveproperty'],
                contentType: 'application/json',
                subprotocol: 'sse',
              },
              {
                href: '/',
                op: [
                  'readproperty',
                  'writeproperty',
                  'observeproperty',
                  'unobserveproperty',
                ],
                subprotocol: 'webthingprotocol',
              },
            ],
            title: 'On/Off',
            type: 'boolean',
          },
        },
        actions: {
          blink: {
            forms: [
              { href: 'actions/blink', op: 'invokeaction' },
              {
                href: '/',
                op: ['invokeaction', 'queryaction', 'cancelaction'],
                subprotocol: 'webthingprotocol',
              },
            ],
            title: 'Blink',
            input: {
              type: 'object',
              properties: {
                count: { type: 'integer' },
              },
            },
          },
        },
        events: {
          overheated: {
            title: 'Overheated',
            data: { type: 'number' },
            forms: [
              {
                href: 'events/overheated',
                op: ['subscribeevent', 'unsubscribeevent'],
                contentType: 'application/json',
                subprotocol: 'sse',
              },
              {
                href: '/',
                op: ['subscribeevent', 'unsubscribeevent'],
                subprotocol: 'webthingprotocol',
              },
            ],
          },
        },
        forms: [
          {
            href: 'properties',
            op: ['readallproperties', 'writemultipleproperties'],
          },
          {
            href: 'properties',
            op: ['observeallproperties', 'unobserveallproperties'],
            contentType: 'application/json',
            subprotocol: 'sse',
          },
          { href: 'actions', op: 'queryallactions' },
          {
            href: 'events',
            op: ['subscribeallevents', 'unsubscribeallevents'],
            contentType: 'application/json',
            subprotocol: 'sse',
          },
          {
            href: '/',
            op: [
              'readallproperties',
              'readmultipleproperties',
              'writeallproperties',
              'writemultipleproperties',
              'observeallproperties',
              'unobserveallproperties',
              'queryallactions',
              'subscribeallevents',
              'unsubscribeallevents',
            ],
            subprotocol: 'webthingprotocol',
          },
        ],
      });
    });

    it('should omit the write operation when all properties are read-only', () => {
      const thing = new Thing({
        title: 'Read-only Thing',
        properties: { status: { type: 'string', readOnly: true } },
      });

      const td = thing.getThingDescription();
      assert.deepEqual(td.forms, [
        { href: 'properties', op: ['readallproperties'] },
        {
          href: '/',
          op: ['readallproperties', 'readmultipleproperties'],
          subprotocol: 'webthingprotocol',
        },
      ]);
    });

    it('should omit observeallproperties when no readable property is observable', () => {
      const thing = new Thing({
        title: 'Unobservable Thing',
        properties: {
          status: { type: 'string' },
          token: { type: 'string', writeOnly: true, observable: true },
        },
      });

      const td = thing.getThingDescription();
      assert.equal(
        td.forms.some(
          (form) =>
            Array.isArray(form.op) && form.op.includes('observeallproperties'),
        ),
        false,
      );
    });
  });

  describe('setPropertyReadHandler', () => {
    it('should throw when the property does not exist', () => {
      const thing = new Thing(partialTD);
      assert.throws(
        () => thing.setPropertyReadHandler('missing', async () => {}),
        /No property called missing could be found/,
      );
    });
  });

  describe('readProperty', () => {
    it('should return the value from the property read handler', async () => {
      const thing = new Thing(partialTD);
      thing.setPropertyReadHandler('on', async () => true);
      const value = await thing.readProperty('on');
      assert.strictEqual(value, true);
    });

    it('should reject when no handler is registered', async () => {
      const thing = new Thing(partialTD);
      await assert.rejects(() => thing.readProperty('on'), /InternalError/);
    });
  });

  describe('readAllProperties', () => {
    it('should return values for readable properties only', async () => {
      const thing = new Thing({
        title: 'Test Thing',
        properties: {
          on: { type: 'boolean' },
          secret: { type: 'string', writeOnly: true },
        },
      });
      thing.setPropertyReadHandler('on', async () => true);
      thing.setPropertyReadHandler('secret', async () => 'hidden');

      assert.deepEqual(await thing.readAllProperties(), { on: true });
    });

    it('should reject when a readable property cannot be read', async () => {
      const thing = new Thing(partialTD);

      await assert.rejects(() => thing.readAllProperties(), /InternalError/);
    });
  });

  describe('setPropertyWriteHandler', () => {
    it('should throw when the property does not exist', () => {
      const thing = new Thing(partialTD);
      assert.throws(
        () => thing.setPropertyWriteHandler('missing', async () => {}),
        /No property called missing could be found/,
      );
    });
  });

  describe('writeProperty', () => {
    it('should return the value from the property write handler', async () => {
      const thing = new Thing(partialTD);
      thing.setPropertyWriteHandler('on', async (value) => value);
      const value = await thing.writeProperty('on', true);
      assert.strictEqual(value, true);
    });

    it('should emit propertyChanged after writing an observable property', async () => {
      const thing = new Thing(partialTD);
      let writtenValue;
      let change;
      thing.setPropertyWriteHandler('on', async (value) => {
        writtenValue = value;
      });
      thing.once('propertyChanged', (...args) => {
        change = args;
      });

      await thing.writeProperty('on', true);

      assert.equal(writtenValue, true);
      assert.equal(change[0], 'on');
      assert.equal(change[1], true);
      assert.equal(typeof change[2], 'string');
    });

    it('should reject when no handler is registered', async () => {
      const thing = new Thing(partialTD);
      await assert.rejects(
        () => thing.writeProperty('on', true),
        /InternalError/,
      );
    });

    it('should not emit propertyChanged when the write fails', async () => {
      const thing = new Thing(partialTD);
      thing.setPropertyWriteHandler('on', async () => {
        throw new Error('write failed');
      });
      let emitted = false;
      thing.once('propertyChanged', () => {
        emitted = true;
      });

      await assert.rejects(
        () => thing.writeProperty('on', true),
        /write failed/,
      );
      assert.equal(emitted, false);
    });
  });

  describe('emitPropertyChange', () => {
    it('should emit the provided value and resolve after emission', async () => {
      const thing = new Thing(partialTD);
      let emittedValue;
      thing.once('propertyChanged', (_name, value) => {
        emittedValue = value;
      });

      await thing.emitPropertyChange('on', true);

      assert.equal(emittedValue, true);
    });

    it('should read and emit the current value when omitted', async () => {
      const thing = new Thing(partialTD);
      thing.setPropertyReadHandler('on', async () => true);
      let emittedValue;
      thing.once('propertyChanged', (_name, value) => {
        emittedValue = value;
      });

      await thing.emitPropertyChange('on');

      assert.equal(emittedValue, true);
    });

    it('should reject for an unknown property, invalid value, or missing read handler', async () => {
      const thing = new Thing(partialTD);

      await assert.rejects(
        () => thing.emitPropertyChange('missing'),
        /NotFoundError/,
      );
      await assert.rejects(
        () => thing.emitPropertyChange('on', 'invalid'),
        /InternalError/,
      );
      await assert.rejects(
        () => thing.emitPropertyChange('on'),
        /InternalError/,
      );
    });

    it('should reject changes for non-observable and write-only properties', async () => {
      const thing = new Thing({
        title: 'Test Thing',
        properties: {
          status: { type: 'boolean' },
          secret: { type: 'boolean', writeOnly: true, observable: true },
        },
      });

      await assert.rejects(
        () => thing.emitPropertyChange('status', true),
        /InternalError/,
      );
      await assert.rejects(
        () => thing.emitPropertyChange('secret', true),
        /InternalError/,
      );
    });
  });

  describe('writeMultipleProperties', () => {
    it('should write all requested writable properties', async () => {
      const thing = new Thing({
        title: 'Writable Thing',
        properties: {
          on: { type: 'boolean' },
          level: { type: 'number' },
          locked: { type: 'boolean', readOnly: true },
        },
      });
      const writtenValues = {};
      thing.setPropertyWriteHandler('on', async (value) => {
        writtenValues.on = value;
      });
      thing.setPropertyWriteHandler('level', async (value) => {
        writtenValues.level = value;
      });

      await thing.writeMultipleProperties({ on: true, level: 50 });
      assert.deepEqual(writtenValues, { on: true, level: 50 });
    });

    it('should reject invalid input before writing any property', async () => {
      const thing = new Thing({
        title: 'Writable Thing',
        properties: {
          on: { type: 'boolean' },
          level: { type: 'number' },
          locked: { type: 'boolean', readOnly: true },
        },
      });
      let written = false;
      thing.setPropertyWriteHandler('on', async () => {
        written = true;
      });
      thing.setPropertyWriteHandler('level', async () => {
        written = true;
      });

      await assert.rejects(
        () => thing.writeMultipleProperties({ on: true, locked: true }),
        /BadRequest/,
      );
      await assert.rejects(
        () => thing.writeMultipleProperties({ on: true, missing: true }),
        /NotFoundError/,
      );
      await assert.rejects(
        () => thing.writeMultipleProperties({ on: false, level: 'invalid' }),
        /BadRequest/,
      );
      await assert.rejects(
        () => thing.writeMultipleProperties(null),
        /BadRequest/,
      );
      assert.equal(written, false);
    });
  });

  describe('setActionInvokeHandler', () => {
    it('should throw when the action does not exist', () => {
      const thing = new Thing(partialTD);
      assert.throws(
        () => thing.setActionInvokeHandler('missing', async () => {}),
        /No action called missing could be found/,
      );
    });
  });

  describe('invokeAction', () => {
    it('should return the result from the action handler', async () => {
      const thing = new Thing(partialTD);
      thing.setActionInvokeHandler('blink', async (input) => input.count);

      const result = await thing.invokeAction('blink', { count: 3 });
      assert.equal(result, 3);
    });

    it('should reject when the action does not exist', async () => {
      const thing = new Thing(partialTD);

      await assert.rejects(
        () => thing.invokeAction('missing', {}),
        /NotFoundError/,
      );
    });
  });

  describe('invokeActionAsync', () => {
    it('should return the initial action status', () => {
      const thing = new Thing(partialTD);
      thing.setActionInvokeHandler('blink', async (input) => input.count);

      const input = { count: 3 };
      const status = thing.invokeActionAsync('blink', input);

      assert.equal(status.status, 'pending');
      assert.match(status.href, /^\/actions\/blink\/[0-9a-f-]+$/);
      assert.equal(typeof status.timeRequested, 'string');
    });

    it('should throw when the action does not exist', () => {
      const thing = new Thing(partialTD);

      assert.throws(
        () => thing.invokeActionAsync('missing', {}),
        /NotFoundError/,
      );
    });
  });

  describe('queryAction', () => {
    it('should throw when the action does not exist', () => {
      const thing = new Thing(partialTD);

      assert.throws(
        () => thing.queryAction('missing', 'request-id'),
        /NotFoundError/,
      );
    });

    it('should throw when the action request does not exist', () => {
      const thing = new Thing(partialTD);

      assert.throws(
        () => thing.queryAction('blink', 'missing-request'),
        /NotFoundError/,
      );
    });
  });

  describe('queryAllActions', () => {
    it('should return request statuses grouped by action, newest first', () => {
      const thing = new Thing({
        ...partialTD,
        actions: {
          ...partialTD.actions,
          fade: {},
          unused: {},
        },
      });
      thing.setActionInvokeHandler('blink', async (input) => input);
      thing.setActionInvokeHandler('fade', async (input) => input);

      const blinkStatus = thing.invokeActionAsync('blink', { count: 1 });
      const firstFadeStatus = thing.invokeActionAsync('fade', { count: 2 });
      const secondFadeStatus = thing.invokeActionAsync('fade', { count: 3 });

      const statuses = thing.queryAllActions();
      assert.deepEqual(
        statuses.blink.map(({ href }) => href),
        [blinkStatus.href],
      );
      assert.deepEqual(
        statuses.fade.map(({ href }) => href),
        [secondFadeStatus.href, firstFadeStatus.href],
      );
      assert.deepEqual(statuses.unused, []);
      assert.ok(
        Date.parse(statuses.fade[0].timeRequested) >=
          Date.parse(statuses.fade[1].timeRequested),
      );
    });
  });

  describe('cancelAction', () => {
    it('should abort and remove the action request', async () => {
      const thing = new Thing(partialTD);
      let actionSignal;
      let resolveStarted;
      const started = new Promise((resolve) => {
        resolveStarted = resolve;
      });
      thing.setActionInvokeHandler(
        'blink',
        async (_input, signal) =>
          new Promise((resolve) => {
            actionSignal = signal;
            resolveStarted();
            signal.addEventListener('abort', resolve, { once: true });
          }),
      );

      const status = thing.invokeActionAsync('blink', {});
      await started;
      thing.cancelAction('blink', status.href.split('/').at(-1));

      assert.equal(actionSignal.aborted, true);
      assert.throws(
        () => thing.queryAction('blink', status.href.split('/').at(-1)),
        /NotFoundError/,
      );
    });

    it('should throw when the action does not exist', () => {
      const thing = new Thing(partialTD);

      assert.throws(
        () => thing.cancelAction('missing', 'request-id'),
        /NotFoundError/,
      );
    });

    it('should throw when the action request does not exist', () => {
      const thing = new Thing(partialTD);

      assert.throws(
        () => thing.cancelAction('blink', 'missing-request'),
        /NotFoundError/,
      );
    });
  });

  describe('emitEvent', () => {
    it('should emit event data with a unique timestamp identifier', () => {
      const thing = new Thing(partialTD);
      const emitted = [];
      thing.on('eventEmitted', (...args) => emitted.push(args));

      thing.emitEvent('overheated', 90);
      thing.emitEvent('overheated', 91);

      assert.equal(emitted[0][0], 'overheated');
      assert.equal(emitted[0][1], 90);
      assert.match(emitted[0][2], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.notEqual(emitted[0][2], emitted[1][2]);
    });

    it('should reject unknown events and data that does not match the schema', () => {
      const thing = new Thing(partialTD);

      assert.throws(() => thing.emitEvent('missing', 90), /NotFoundError/);
      assert.throws(
        () => thing.emitEvent('overheated', 'hot'),
        /InternalError/,
      );
    });
  });
});
