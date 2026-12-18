import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import expressWs from 'express-ws';
import SecuritySchemeFactory from './security-scheme-factory.js';

/** @typedef {express.Request} Request */
/** @typedef {express.Response} Response */
/** @typedef {import('node:https').ServerOptions} HttpsServerOptions */
/** @typedef {import('jose').JSONWebKeySet} JSONWebKeySet */
/** @typedef {import('./thing.js').default} Thing */
/** @typedef {import('./basic-security-scheme.js').BasicAuthenticationOptions} BasicAuthenticationOptions */
/** @typedef {import('./bearer-security-scheme.js').JWTVerificationOptions} JWTVerificationOptions */

/**
 * @typedef {{
 *   tls?: HttpsServerOptions,
 *   domain?: string,
 *   basic?: BasicAuthenticationOptions,
 *   jwt?: JWTVerificationOptions,
 *   apiKey?: string
 * }} ThingServerOptions
 */

class ThingServer {
  /**
   * Construct the Thing Server.
   *
   * @param {Thing} thing The Thing to serve.
   * @param {ThingServerOptions} [options] Optional TLS, public domain and security settings.
   */
  constructor(thing, options = {}) {
    this.thing = thing;
    this.tlsOptions = options.tls;
    this.domain = options.domain;

    this.app = express();
    /** @type {import('node:http').Server | import('node:https').Server | null} */
    this.server = null;
    /** @type {import('express-ws').Instance | null} */
    this.webSocketServer = null;

    this.app.get(
      '/',
      /**
       * Get Thing Description
       *
       * The Thing Description resource is unauthenticated.
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const host = this.domain ?? request.headers.host;
        const protocol = request.secure ? 'https' : 'http';
        response.json(this.thing.getThingDescription(host, protocol));
      },
    );

    // Validate TLS options if present
    if (
      this.tlsOptions &&
      !this.tlsOptions.pfx &&
      !(this.tlsOptions.key && this.tlsOptions.cert)
    ) {
      throw new TypeError(
        'TLS options must include a private key and certificate or a PFX bundle',
      );
    }

    // Validate that security member only has one value
    const securityNames = Array.isArray(thing.security)
      ? thing.security
      : [thing.security];
    if (securityNames.length !== 1) {
      throw new TypeError(
        'ThingServer supports one top-level security scheme at a time',
      );
    }

    // Generate security scheme from security scheme description
    this.securityScheme = new SecuritySchemeFactory(
      thing.securityDefinitions,
      options,
    ).create(securityNames[0]);

    // Generate security middleware from security scheme
    this.securityMiddleware = this.securityScheme.createMiddleware();

    // Use security middleware with server
    // Note: WebSocket connections authenticated after upgrade so drop the
    // connection on authentication failure rather than 401
    this.app.use(this.securityMiddleware);

    // Allow bare values in JSON
    // Note: Only parses payloads after authentication where applicable
    this.app.use(express.json({ strict: false }));

    this.app.get(
      '/properties/:name',
      /**
       * Read or Observe Property
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;

        const requestedEventStream =
          request.accepts('text/event-stream') &&
          !request.accepts('application/json');

        if (requestedEventStream) {
          const property = this.thing.properties.get(name);
          if (!property) {
            response.status(404).send();
            return;
          } else if (
            property.writeOnly === true ||
            property.observable !== true
          ) {
            response.status(406).send();
            return;
          }

          response.status(200);
          response.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          /**
           * @param {string} changedName The name of the Property that changed.
           * @param {any} value The new value of the changed Property.
           * @param {string} eventId Event ID in date-time format.
           */
          const onPropertyChanged = (changedName, value, eventId) => {
            if (changedName !== name || response.writableEnded) {
              return;
            }
            response.write(
              `event: ${name}\ndata: ${JSON.stringify(value)}\nid: ${eventId}\n\n`,
            );
          };

          this.thing.on('propertyChanged', onPropertyChanged);
          response.on('close', () => {
            this.thing.off('propertyChanged', onPropertyChanged);
          });
          response.flushHeaders();
          return;
        }

        let value;
        try {
          value = await this.thing.readProperty(name);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(200).json(value);
      },
    );

    this.app.put(
      '/properties/:name',
      /**
       * Write Property
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const value = request.body;
        try {
          await this.thing.writeProperty(name, value);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'BadRequest':
              response.status(400).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.get(
      '/properties',
      /**
       * Read All Properties
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        const requestedEventStream =
          request.accepts('text/event-stream') &&
          !request.accepts('application/json');

        if (requestedEventStream) {
          if (this.thing.properties.size === 0) {
            response.status(404).send();
            return;
          }

          const observableProperties = new Set(
            [...this.thing.properties]
              .filter(
                ([, property]) =>
                  property.observable === true && property.writeOnly !== true,
              )
              .map(([name]) => name),
          );
          if (observableProperties.size === 0) {
            response.status(406).send();
            return;
          }

          response.status(200);
          response.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          /**
           * @param {string} name The name of the Property that changed.
           * @param {any} value The new value of the changed Property.
           * @param {string} eventId Event ID in date-time format.
           */
          const onPropertyChanged = (name, value, eventId) => {
            if (!observableProperties.has(name) || response.writableEnded) {
              return;
            }
            response.write(
              `event: ${name}\ndata: ${JSON.stringify(value)}\nid: ${eventId}\n\n`,
            );
          };

          this.thing.on('propertyChanged', onPropertyChanged);
          response.on('close', () => {
            this.thing.off('propertyChanged', onPropertyChanged);
          });
          response.flushHeaders();
          return;
        }

        if (this.thing.properties.size === 0) {
          response.status(404).send();
          return;
        }
        try {
          const values = await this.thing.readAllProperties();
          response.status(200).json(values);
        } catch {
          response.status(500).send();
        }
      },
    );

    this.app.put(
      '/properties',
      /**
       * Write Multiple Properties
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        try {
          await this.thing.writeMultipleProperties(request.body);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'BadRequest':
              response.status(400).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.post(
      '/actions/:name',
      /**
       * Invoke Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const input = request.body;
        const action = this.thing.actions.get(name);

        if (action?.synchronous === true) {
          // Synchronous action
          let output;
          try {
            output = await this.thing.invokeAction(name, input);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : 'InternalError';
            switch (errorMessage) {
              case 'NotFoundError':
                response.status(404).send();
                break;
              case 'BadRequest':
                response.status(400).send();
                break;
              case 'InternalError':
                response.status(500).send();
                break;
              default:
                response.status(500).send();
            }
            return;
          }
          if (output != undefined) {
            response.status(200).send(output);
          } else {
            response.status(204).send();
          }
        } else {
          // Asynchronous action
          let actionStatus;
          try {
            actionStatus = this.thing.invokeActionAsync(name, input);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : 'InternalError';
            switch (errorMessage) {
              case 'NotFoundError':
                response.status(404).send();
                break;
              case 'BadRequest':
                response.status(400).send();
                break;
              case 'InternalError':
                response.status(500).send();
                break;
              default:
                response.status(500).send();
            }
            return;
          }
          response.location(actionStatus.href).status(201).json(actionStatus);
          return;
        }
      },
    );

    this.app.get(
      '/actions/:name/:actionID',
      /**
       * Query Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const actionID = Array.isArray(request.params.actionID)
          ? request.params.actionID[0]
          : request.params.actionID;
        try {
          const actionStatus = this.thing.queryAction(name, actionID);
          response.status(200).json(actionStatus);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          if (errorMessage === 'NotFoundError') {
            response.status(404).send();
          } else {
            response.status(500).send();
          }
          return;
        }
      },
    );

    this.app.delete(
      '/actions/:name/:actionID',
      /**
       * Cancel Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const actionID = Array.isArray(request.params.actionID)
          ? request.params.actionID[0]
          : request.params.actionID;
        try {
          this.thing.cancelAction(name, actionID);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'ConflictError':
              response.status(409).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.get(
      '/actions',
      /**
       * Query All Actions
       *
       * @param {Request} _request
       * @param {Response} response
       */
      (_request, response) => {
        if (this.thing.actions.size === 0) {
          response.status(404).send();
          return;
        }
        response.status(200).json(this.thing.queryAllActions());
      },
    );

    this.app.get(
      '/events/:name',
      /**
       * Subscribe to an Event
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        if (!this.thing.events.has(name)) {
          response.status(404).send();
          return;
        }
        if (!request.accepts('text/event-stream')) {
          response.status(406).send();
          return;
        }

        response.status(200);
        response.set({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        /**
         * @param {string} eventName The name of the Event that occurred.
         * @param {any} data The event data.
         * @param {string} eventId Event ID in date-time format.
         */
        const onEventEmitted = (eventName, data, eventId) => {
          if (eventName !== name || response.writableEnded) {
            return;
          }
          const dataLine =
            data === undefined ? '' : `data: ${JSON.stringify(data)}\n`;
          response.write(`event: ${name}\n${dataLine}id: ${eventId}\n\n`);
        };

        this.thing.on('eventEmitted', onEventEmitted);
        response.on('close', () => {
          this.thing.off('eventEmitted', onEventEmitted);
        });
        response.flushHeaders();
      },
    );

    this.app.get(
      '/events',
      /**
       * Subscribe to all Events
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        if (this.thing.events.size === 0) {
          response.status(404).send();
          return;
        }
        if (!request.accepts('text/event-stream')) {
          response.status(406).send();
          return;
        }

        response.status(200);
        response.set({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        /**
         * @param {string} eventName The name of the Event that occurred.
         * @param {any} data The event data.
         * @param {string} eventId Event ID in date-time format.
         */
        const onEventEmitted = (eventName, data, eventId) => {
          if (response.writableEnded) {
            return;
          }
          const dataLine =
            data === undefined ? '' : `data: ${JSON.stringify(data)}\n`;
          response.write(`event: ${eventName}\n${dataLine}id: ${eventId}\n\n`);
        };

        this.thing.on('eventEmitted', onEventEmitted);
        response.on('close', () => {
          this.thing.off('eventEmitted', onEventEmitted);
        });
        response.flushHeaders();
      },
    );
  }

  /**
   * Start the Thing Server.
   *
   * @param {number} port The TCP port number to listen on.
   */
  start(port) {
    const onListening = () => {
      const protocol = this.tlsOptions ? 'HTTPS' : 'HTTP';
      console.log(`Web Thing being served over ${protocol} on port ${port}`);
    };

    // Create HTTP or HTTPS server
    const server = this.tlsOptions
      ? createHttpsServer(this.tlsOptions, this.app)
      : createHttpServer(this.app);
    this.server = server;

    // Attach WebSocket support
    this.webSocketServer = expressWs(this.app, server);

    // Get underlying WebSocket server instance
    const webSocketServer = this.webSocketServer.getWss();

    // Select the Web Thing Protocol when the client requests it.
    webSocketServer.options.handleProtocols = (protocols) =>
      [...protocols].includes('webthingprotocol') ? 'webthingprotocol' : false;

    // Register a WebSocket route for Web Thing Protocol requests.
    this.webSocketServer.app.ws('/', (webSocket, request) => {
      const host = this.domain ?? request.headers.host;
      const protocol = request.secure ? 'https' : 'http';
      const thingID =
        this.thing.getThingDescription(host, protocol).id ??
        `${protocol}://${host}/`;

      webSocket.on('message', async (data) => {
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }

        if (
          message === null ||
          typeof message !== 'object' ||
          Array.isArray(message) ||
          message.messageType !== 'request' ||
          message.operation !== 'readproperty'
        ) {
          return;
        }

        const name = typeof message.name === 'string' ? message.name : '';
        /** @type {{
         *   thingID: string,
         *   messageID: string,
         *   messageType: 'response',
         *   operation: 'readproperty',
         *   name: string,
         *   timestamp?: string,
         *   correlationID?: string,
         *   value?: any,
         *   error?: {status: number, type: string, title: string, detail: string}
         * }} */
        const response = {
          thingID,
          messageID: randomUUID(),
          messageType: 'response',
          operation: 'readproperty',
          name,
          ...(typeof message.correlationID === 'string'
            ? { correlationID: message.correlationID }
            : {}),
        };

        const property = this.thing.properties.get(name);
        if (!property) {
          response.error = {
            status: 404,
            type: 'https://w3c.github.io/web-thing-protocol/errors#404',
            title: 'Not Found',
            detail: `No property found with the name '${name}'`,
          };
        } else if (property.writeOnly === true) {
          response.error = {
            status: 400,
            type: 'https://w3c.github.io/web-thing-protocol/errors#400',
            title: 'Bad Request',
            detail: `Property '${name}' is write-only`,
          };
        } else {
          try {
            response.value = await this.thing.readProperty(name);
          } catch {
            response.error = {
              status: 500,
              type: 'https://w3c.github.io/web-thing-protocol/errors#500',
              title: 'Internal Server Error',
              detail: `Reading the '${name}' property unexpectedly failed`,
            };
          }
        }

        response.timestamp = new Date().toISOString();
        if (webSocket.readyState === webSocket.OPEN) {
          webSocket.send(JSON.stringify(response));
        }
      });
    });

    // Start listening on the requested port
    server.listen(port, onListening);
  }

  /**
   * Stop the Thing Server.
   */
  stop() {
    if (this.webSocketServer) {
      const wsServer = this.webSocketServer.getWss();
      for (const webSocket of wsServer.clients) {
        webSocket.close(1001, 'Server shutting down');
      }
      wsServer.close();
    }
    if (this.server) {
      this.server.close();
    }
  }
}

export default ThingServer;
