import { randomUUID } from 'node:crypto';

/** @typedef {import('ws').WebSocket} WebSocket */
/** @typedef {import('ws').RawData} RawData */
/** @typedef {import('./thing.js').default} Thing */
/** @typedef {import('./types.js').WebThingProtocolMessage} WebThingProtocolMessage */

class WebThingProtocolHandler {
  /**
   * @param {Thing} thing
   * @param {string} thingID
   */
  constructor(thing, thingID) {
    this.thing = thing;
    this.thingID = thingID;
  }

  /**
   * Process an incoming Web Thing Protocol message.
   *
   * @param {WebSocket} webSocket
   * @param {RawData} data
   */
  async handleMessage(webSocket, data) {
    /** @type {WebThingProtocolMessage} */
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
      message.messageType !== 'request'
    ) {
      return;
    }

    switch (message.operation) {
      case 'readproperty':
        await this.#readProperty(webSocket, message);
        break;
      case 'writeproperty':
        await this.#writeProperty(webSocket, message);
        break;
    }
  }

  /**
   * @param {WebThingProtocolMessage} message
   * @returns {WebThingProtocolMessage}
   */
  #createResponse(message) {
    const name = typeof message.name === 'string' ? message.name : '';
    return {
      thingID: this.thingID,
      messageID: randomUUID(),
      messageType: 'response',
      operation: message.operation,
      name,
      ...(typeof message.correlationID === 'string'
        ? { correlationID: message.correlationID }
        : {}),
    };
  }

  /**
   * @param {WebSocket} webSocket
   * @param {WebThingProtocolMessage} message
   */
  async #readProperty(webSocket, message) {
    const response = this.#createResponse(message);
    const property = this.thing.properties.get(response.name);
    if (!property) {
      response.error = {
        status: 404,
        type: 'https://w3c.github.io/web-thing-protocol/errors#404',
        title: 'Not Found',
        detail: `No property found with the name '${response.name}'`,
      };
    } else if (property.writeOnly === true) {
      response.error = {
        status: 400,
        type: 'https://w3c.github.io/web-thing-protocol/errors#400',
        title: 'Bad Request',
        detail: `Property '${response.name}' is write-only`,
      };
    } else {
      try {
        response.value = await this.thing.readProperty(response.name);
      } catch {
        response.error = {
          status: 500,
          type: 'https://w3c.github.io/web-thing-protocol/errors#500',
          title: 'Internal Server Error',
          detail: `Reading the '${response.name}' property unexpectedly failed`,
        };
      }
    }

    this.#sendResponse(webSocket, response);
  }

  /**
   * @param {WebSocket} webSocket
   * @param {WebThingProtocolMessage} message
   */
  async #writeProperty(webSocket, message) {
    const response = this.#createResponse(message);
    const property = this.thing.properties.get(response.name);
    if (!property) {
      response.error = {
        status: 404,
        type: 'https://w3c.github.io/web-thing-protocol/errors#404',
        title: 'Not Found',
        detail: `No property found with the name '${response.name}'`,
      };
    } else if (property.readOnly === true || !Object.hasOwn(message, 'value')) {
      response.error = {
        status: 400,
        type: 'https://w3c.github.io/web-thing-protocol/errors#400',
        title: 'Bad Request',
        detail:
          property.readOnly === true
            ? `Property '${response.name}' is read-only`
            : 'A value must be provided',
      };
    } else {
      try {
        await this.thing.writeProperty(response.name, message.value);
        if (property.writeOnly !== true) {
          response.value = message.value;
        }
      } catch (error) {
        const status =
          error instanceof Error && error.message === 'NotFoundError'
            ? 404
            : error instanceof Error && error.message === 'BadRequest'
              ? 400
              : 500;
        const details = {
          400: {
            type: 'https://w3c.github.io/web-thing-protocol/errors#400',
            title: 'Bad Request',
            detail: `The value for property '${response.name}' is invalid`,
          },
          404: {
            type: 'https://w3c.github.io/web-thing-protocol/errors#404',
            title: 'Not Found',
            detail: `No property found with the name '${response.name}'`,
          },
          500: {
            type: 'https://w3c.github.io/web-thing-protocol/errors#500',
            title: 'Internal Server Error',
            detail: `Writing the '${response.name}' property unexpectedly failed`,
          },
        }[status];
        response.error = { status, ...details };
      }
    }

    response.timestamp = new Date().toISOString();
    this.#sendResponse(webSocket, response);
  }

  /**
   * @param {WebSocket} webSocket
   * @param {WebThingProtocolMessage} response
   */
  #sendResponse(webSocket, response) {
    if (webSocket.readyState === webSocket.OPEN) {
      response.timestamp ??= new Date().toISOString();
      webSocket.send(JSON.stringify(response));
    }
  }
}

export default WebThingProtocolHandler;
