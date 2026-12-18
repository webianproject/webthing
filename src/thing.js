import ValidationError from './validation-error.js';
import PropertyAffordance from './property-affordance.js';
import ActionAffordance from './action-affordance.js';
import EventAffordance from './event-affordance.js';
import { EventEmitter } from 'node:events';
/** @import {SecuritySchemeDescription, PartialPropertyDescription, PropertyDescription,
 *    PartialActionDescription, ActionDescription, PartialThingDescription,
 *    PartialEventDescription, EventDescription, ThingDescription, ActionStatus} from "./types.js"
 */

/**
 * Thing
 *
 * Represents a Web Thing.
 *
 * Implements a Thing from the W3C WoT Thing Description 1.1 specification.
 * https://www.w3.org/TR/wot-thing-description/#thing
 */
class Thing extends EventEmitter {
  DEFAULT_CONTEXT = 'https://www.w3.org/2022/wot/td/v1.1';

  /**
   * @type {string|Array<string|Record<string, string>>}
   */
  context = this.DEFAULT_CONTEXT;

  /**
   * @type {string}
   */
  title = '';

  /**
   * @type {string|undefined}
   */
  id;

  /**
   * @type {Map<string, PropertyAffordance>}
   */
  properties = new Map();

  /**
   * @type {Map<string, ActionAffordance>}
   */
  actions = new Map();

  /**
   * @type {Map<string, EventAffordance>}
   */
  events = new Map();

  #lastPropertyChangeTimestamp = 0;

  #lastEventTimestamp = 0;

  /**
   * @type {Record<string, SecuritySchemeDescription>}
   */
  securityDefinitions = {
    nosec_sc: {
      scheme: 'nosec',
    },
  };

  /**
   * @type {string|Array<string>}
   */
  security = 'nosec_sc';

  /**
   * @type {URL|undefined}
   */
  base;

  /**
   * Construct Thing from partial Thing Description.
   *
   * @param {PartialThingDescription} partialTD A partial Thing Description
   *   to which Forms will be added.
   */
  constructor(partialTD) {
    super();

    // Create an empty validation error to collect errors during parsing.
    let validationError = new ValidationError([]);

    // Parse id member
    try {
      this.#parseIdMember(partialTD.id);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse base member
    try {
      this.#parseBaseMember(partialTD.base);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse @context member
    try {
      this.#parseContextMember(partialTD['@context']);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse title member
    try {
      this.#parseTitleMember(partialTD.title);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse properties member
    try {
      this.#parsePropertiesMember(partialTD.properties);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse actions member
    try {
      this.#parseActionsMember(partialTD.actions);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse events member
    try {
      this.#parseEventsMember(partialTD.events);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse securityDefinitions member
    try {
      this.#parseSecurityDefinitionsMember(partialTD.securityDefinitions);
    } catch (error) {
      validationError.merge(error);
    }

    // Parse security member
    try {
      this.#parseSecurityMember(partialTD.security);
    } catch (error) {
      validationError.merge(error);
    }

    // TODO: Parse other members

    if (validationError.validationErrors.length > 0) {
      throw validationError;
    }
  }

  /**
   * Validate securityDefinitions member.
   *
   * @param {Record<string, SecuritySchemeDescription>|undefined} securityDefinitions
   * @throws {ValidationError} A validation error.
   */
  #parseSecurityDefinitionsMember(securityDefinitions) {
    if (securityDefinitions === undefined) {
      return;
    }

    if (
      securityDefinitions === null ||
      typeof securityDefinitions !== 'object' ||
      Array.isArray(securityDefinitions)
    ) {
      throw new ValidationError([
        {
          field: 'securityDefinitions',
          description: 'securityDefinitions member is not an object',
        },
      ]);
    }

    /** @type {Array<{field: string, description: string}>} */
    const errors = [];
    for (const [name, description] of Object.entries(securityDefinitions)) {
      const field = `securityDefinitions.${name}`;
      if (
        description === null ||
        typeof description !== 'object' ||
        Array.isArray(description)
      ) {
        errors.push({
          field,
          description: 'security scheme description is not an object',
        });
        continue;
      }

      if (typeof description.scheme !== 'string' || !description.scheme) {
        errors.push({
          field: `${field}.scheme`,
          description: 'scheme member is required and must be a string',
        });
      }

      const type = description['@type'];
      if (
        type !== undefined &&
        !(
          typeof type === 'string' ||
          (Array.isArray(type) &&
            type.every((item) => typeof item === 'string'))
        )
      ) {
        errors.push({
          field: `${field}.@type`,
          description: '@type member has an invalid type',
        });
      }

      for (const [member, value] of Object.entries({
        description: description.description,
        proxy: description.proxy,
        authorization: description.authorization,
        name: description.name,
        alg: description.alg,
        format: description.format,
        in: description.in,
      })) {
        if (value !== undefined && typeof value !== 'string') {
          errors.push({
            field: `${field}.${member}`,
            description: `${member} member has an invalid type`,
          });
        }
      }

      if (description.descriptions !== undefined) {
        const descriptions = description.descriptions;
        if (
          descriptions === null ||
          typeof descriptions !== 'object' ||
          Array.isArray(descriptions) ||
          Object.values(descriptions).some((value) => typeof value !== 'string')
        ) {
          errors.push({
            field: `${field}.descriptions`,
            description: 'descriptions member must be an object of strings',
          });
        }
      }
    }

    if (errors.length > 0) {
      throw new ValidationError(errors);
    }

    this.securityDefinitions = securityDefinitions;
  }

  /**
   * Validate security member and its references to securityDefinitions.
   *
   * @param {string|Array<string>|undefined} security
   * @throws {ValidationError} A validation error.
   */
  #parseSecurityMember(security) {
    if (security === undefined) {
      if (!Object.hasOwn(this.securityDefinitions, 'nosec_sc')) {
        throw new ValidationError([
          {
            field: 'security',
            description:
              'Default security scheme "nosec_sc" is not defined in securityDefinitions',
          },
        ]);
      }
      return;
    }

    const schemes = typeof security === 'string' ? [security] : security;
    if (!Array.isArray(schemes) || schemes.length === 0) {
      throw new ValidationError([
        {
          field: 'security',
          description: 'security member must be a string or non-empty array',
        },
      ]);
    }

    /** @type {Array<{field: string, description: string}>} */
    const errors = [];
    schemes.forEach((scheme, index) => {
      const field =
        typeof security === 'string' ? 'security' : `security.${index}`;
      if (typeof scheme !== 'string' || scheme.length === 0) {
        errors.push({
          field,
          description: 'security member must contain non-empty strings',
        });
      } else if (!Object.hasOwn(this.securityDefinitions, scheme)) {
        errors.push({
          field,
          description: `Security scheme "${scheme}" is not defined in securityDefinitions`,
        });
      }
    });

    if (errors.length > 0) {
      throw new ValidationError(errors);
    }

    this.security = security;
  }

  /**
   * Parse the base member of a Thing Description.
   *
   * Note: If being served with ThingServer, the base can automatically be
   * derived from the Host header of an HTTP request for the Thing Description
   * so does not need to be provided in the partialTD when instantiating the
   * Thing.
   *
   * @param {string|undefined} base The base URL, if any, provided in the partialTD.
   * @throws {ValidationError} A validation error.
   */
  #parseBaseMember(base) {
    // If no base member is provided then assume it will be automatically
    // generated and continue.
    if (base === undefined) {
      return;
    }

    // Test whether the provided base member is a valid URL
    try {
      const baseURL = new URL(base);
      this.base = baseURL;
    } catch (error) {
      console.error(
        `Error instantiating URL from provided base member: ${error}`,
      );
      throw new ValidationError([
        {
          field: 'base',
          description: 'base is not a valid URL',
        },
      ]);
    }
  }

  /**
   * Parse the @context member of a Thing Description.
   *
   * @param {string|Array<string|Record<string, string>>|undefined} context The @context, if any, provided in the partialTD.
   * @throws {ValidationError} A validation error.
   */
  #parseContextMember(context) {
    // If no @context provided then set it to the default
    if (context === undefined) {
      this.context = this.DEFAULT_CONTEXT;
      return;
    }

    // If @context is a string but not the default then turn it into an Array
    // and add the default as well
    if (typeof context === 'string') {
      if (context == this.DEFAULT_CONTEXT) {
        this.context = context;
        return;
      } else {
        this.context = new Array();
        this.context.push(context);
        this.context.push(this.DEFAULT_CONTEXT);
      }
      return;
    }

    // If @context is provided and it's an array but doesn't contain the default,
    // then add the default
    if (Array.isArray(context)) {
      // TODO: Check that members of the Array are valid
      this.context = context;
      if (!this.context.includes(this.DEFAULT_CONTEXT)) {
        this.context.push(this.DEFAULT_CONTEXT);
      }
      return;
    }

    // If @context is set but it's not a string or Array then it's invalid
    throw new ValidationError([
      {
        field: 'title',
        description: 'context member is set but is not a string or Array',
      },
    ]);
  }

  /**
   * Parse the title member of a Thing Description.
   *
   * @param {string} title The title provided in the partialTD.
   * @throws {ValidationError} A validation error.
   */
  #parseTitleMember(title) {
    // Require the user to provide a title
    if (!title) {
      throw new ValidationError([
        {
          field: '(root)',
          description: 'Mandatory title member not provided',
        },
      ]);
    }

    if (typeof title !== 'string') {
      throw new ValidationError([
        {
          field: 'title',
          description: 'title member is not a string',
        },
      ]);
    }

    this.title = title;
  }

  /**
   * Parse the properties member of a Thing Description.
   *
   * @param {Record<string, PartialPropertyDescription>|undefined} propertyDescriptions Map of property
   *   descriptions provided in a partial TD, indexed by property name.
   */
  #parsePropertiesMember(propertyDescriptions) {
    // If the properties member is not set then continue
    if (!propertyDescriptions) {
      return;
    }

    // If the provided properties member is not an object then throw a validation error
    if (typeof propertyDescriptions !== 'object') {
      throw new ValidationError([
        {
          field: 'properties',
          description: 'properties member is not an object',
        },
      ]);
    }

    // Generate a map of Property objects from property descriptions
    for (const propertyName in propertyDescriptions) {
      this.addProperty(propertyName, propertyDescriptions[propertyName]);
    }
  }

  /**
   * Parse the actions member of a Thing Description.
   *
   * @param {Record<string, PartialActionDescription>|undefined} actionDescriptions Map of action
   *   descriptions provided in a partial TD, indexed by action name.
   */
  #parseActionsMember(actionDescriptions) {
    // If the actions member is not set then continue
    if (!actionDescriptions) {
      return;
    }

    // If the provided actions member is not an object then throw a validation error
    if (typeof actionDescriptions !== 'object') {
      throw new ValidationError([
        {
          field: 'actions',
          description: 'actions member is not an object',
        },
      ]);
    }

    // Generate a map of Action objects from action descriptions
    for (const actionName in actionDescriptions) {
      this.addAction(actionName, actionDescriptions[actionName]);
    }
  }

  /**
   * Parse the events member of a Thing Description.
   *
   * @param {Record<string, PartialEventDescription>|undefined} eventDescriptions Map of event
   *   descriptions provided in a partial TD, indexed by event name.
   */
  #parseEventsMember(eventDescriptions) {
    if (!eventDescriptions) {
      return;
    }

    if (typeof eventDescriptions !== 'object') {
      throw new ValidationError([
        {
          field: 'events',
          description: 'events member is not an object',
        },
      ]);
    }

    for (const eventName in eventDescriptions) {
      this.addEvent(eventName, eventDescriptions[eventName]);
    }
  }

  /**
   * Add a Property.
   *
   * @param {string} propertyName The name of the property to add.
   * @param {PartialPropertyDescription} propertyDescription A description of a
   *   PropertyAffordance from a Thing Description.
   */
  addProperty(propertyName, propertyDescription) {
    let property = new PropertyAffordance(propertyName, propertyDescription);
    this.properties.set(propertyName, property);
  }

  /**
   * Add an Action.
   *
   * @param {string} actionName The name of the action to add.
   * @param {PartialActionDescription} actionDescription A description of an
   *   ActionAffordance from a Thing Description.
   */
  addAction(actionName, actionDescription) {
    let action = new ActionAffordance(actionName, actionDescription);
    this.actions.set(actionName, action);
  }

  /**
   * Add an Event.
   *
   * @param {string} eventName The name of the event to add.
   * @param {PartialEventDescription} eventDescription A partial EventAffordance
   *   description from a Thing Description.
   */
  addEvent(eventName, eventDescription) {
    const event = new EventAffordance(eventName, eventDescription);
    this.events.set(eventName, event);
  }

  /**
   * Parse id member.
   *
   * @param {string|undefined} id The Thing ID, if any, provided in the partial TD.
   * @throws {ValidationError} A validation error.
   */
  #parseIdMember(id) {
    if (id === undefined) {
      return;
    }

    if (typeof id !== 'string') {
      throw new ValidationError([
        {
          field: 'id',
          description: 'id member is not a string',
        },
      ]);
    }

    try {
      new URL(id);
    } catch {
      throw new ValidationError([
        {
          field: 'id',
          description: 'id is not a valid URL',
        },
      ]);
    }

    this.id = id;
  }

  /**
   * Get Thing Description.
   *
   * @param {string|undefined} host The host at which the Thing is being served.
   * @param {'http'|'https'} [protocol] The protocol used to serve the Thing.
   * @returns {ThingDescription} A complete Thing Description for the Thing.
   */
  getThingDescription(host, protocol = 'http') {
    let webSocketHref = '/';
    if (host) {
      const webSocketProtocol = protocol === 'https' ? 'wss' : 'ws';
      webSocketHref = `${webSocketProtocol}://${host}/`;
    } else if (this.base) {
      const webSocketBase = new URL('/', this.base);
      webSocketBase.protocol =
        webSocketBase.protocol === 'https:' ? 'wss:' : 'ws:';
      webSocketHref = webSocketBase.href;
    }

    /**
     * @type {Record<string, PropertyDescription>}
     */
    let properties = {};
    for (const propertyName of this.properties.keys()) {
      const property = this.properties.get(propertyName);
      if (property) {
        properties[propertyName] = property.getMetadata(webSocketHref);
      }
    }

    /**
     * @type {Record<string, ActionDescription>}
     */
    let actions = {};
    for (const actionName of this.actions.keys()) {
      const action = this.actions.get(actionName);
      if (action) {
        actions[actionName] = action.getMetadata(webSocketHref);
      }
    }

    /**
     * @type {Record<string, EventDescription>}
     */
    let events = {};
    for (const eventName of this.events.keys()) {
      const event = this.events.get(eventName);
      if (event) {
        events[eventName] = event.getMetadata(webSocketHref);
      }
    }

    /** @type {ThingDescription} */
    const thingDescription = {
      '@context': this.context,
      title: this.title,
      securityDefinitions: this.securityDefinitions,
      security: this.security,
    };
    // If a base argument is provided then use that, otherwise use the base provided in the
    // partial Thing Description.
    if (host) {
      thingDescription.base = `${protocol}://${host}/`;
    } else if (this.base) {
      thingDescription.base = this.base.href;
    }
    if (this.id !== undefined) {
      thingDescription.id = this.id;
    } else if (host) {
      thingDescription.id = new URL('/', `${protocol}://${host}`).href;
    } else if (this.base) {
      thingDescription.id = this.base.href;
    }
    // If properties are defined then add a properties member
    if (Object.keys(properties).length > 0) {
      thingDescription.properties = properties;
      const propertyOperations = ['readallproperties'];
      if (
        [...this.properties.values()].some((property) => !property.readOnly)
      ) {
        propertyOperations.push('writemultipleproperties');
      }
      thingDescription.forms = [{ href: 'properties', op: propertyOperations }];
      if (
        [...this.properties.values()].some(
          (property) =>
            property.observable === true && property.writeOnly !== true,
        )
      ) {
        thingDescription.forms.push({
          href: 'properties',
          op: ['observeallproperties', 'unobserveallproperties'],
          contentType: 'application/json',
          subprotocol: 'sse',
        });
      }
    }

    // If actions are defined then add an actions member
    if (Object.keys(actions).length > 0) {
      thingDescription.actions = actions;
      thingDescription.forms ??= [];
      thingDescription.forms.push({
        href: 'actions',
        op: 'queryallactions',
      });
    }

    // If events are defined then add an events member
    if (Object.keys(events).length > 0) {
      thingDescription.events = events;
      thingDescription.forms ??= [];
      thingDescription.forms.push({
        href: 'events',
        op: ['subscribeallevents', 'unsubscribeallevents'],
        contentType: 'application/json',
        subprotocol: 'sse',
      });
    }

    const webSocketOperations = [];
    if (Object.keys(properties).length > 0) {
      const propertyValues = [...this.properties.values()];
      const hasReadableProperty = propertyValues.some(
        (property) => property.writeOnly !== true,
      );
      const hasWritableProperty = propertyValues.some(
        (property) => property.readOnly !== true,
      );

      if (
        hasReadableProperty &&
        propertyValues.every((property) => property.writeOnly !== true)
      ) {
        webSocketOperations.push('readallproperties');
      }
      if (hasReadableProperty) {
        webSocketOperations.push('readmultipleproperties');
      }
      if (
        hasWritableProperty &&
        propertyValues.every((property) => property.readOnly !== true)
      ) {
        webSocketOperations.push('writeallproperties');
      }
      if (hasWritableProperty) {
        webSocketOperations.push('writemultipleproperties');
      }
      if (
        propertyValues.some(
          (property) =>
            property.writeOnly !== true && property.observable === true,
        )
      ) {
        webSocketOperations.push(
          'observeallproperties',
          'unobserveallproperties',
        );
      }
    }
    if (Object.keys(actions).length > 0) {
      webSocketOperations.push('queryallactions');
    }
    if (Object.keys(events).length > 0) {
      webSocketOperations.push('subscribeallevents', 'unsubscribeallevents');
    }

    if (webSocketOperations.length > 0) {
      thingDescription.forms ??= [];
      thingDescription.forms.push({
        href: webSocketHref,
        op: webSocketOperations,
        subprotocol: 'webthingprotocol',
      });
    }

    return thingDescription;
  }

  /**
   * Set Property Read Handler.
   *
   * @param {string} name The name of the property to handle.
   * @param {() => Promise<any>} handler A function to handle property reads.
   */
  setPropertyReadHandler(name, handler) {
    let property = this.properties.get(name);
    if (!property) {
      throw new Error(`No property called ${name} could be found`);
    }
    property.setReadHandler(handler);
  }

  /**
   * Set Property Write Handler.
   *
   * @param {string} name The name of the property to handle.
   * @param {(value: any) => Promise<void>} handler An async function to handle property writes.
   */
  setPropertyWriteHandler(name, handler) {
    let property = this.properties.get(name);
    if (!property) {
      throw new Error(`No property called ${name} could be found`);
    }
    property.setWriteHandler(handler);
  }

  /**
   * Set Action Invoke Handler.
   *
   * @param {string} name The name of the action to handle.
   * @param {(value: any, signal?: AbortSignal) => Promise<any>} handler An async function to handle action invocations.
   */
  setActionInvokeHandler(name, handler) {
    let action = this.actions.get(name);
    if (!action) {
      throw new Error(`No action called ${name} could be found`);
    }
    action.setInvokeHandler(handler);
  }

  /**
   * Read Property.
   *
   * @param {string} name The name of the property to read.
   * @returns {any} The current value of the property, with a format conforming
   *   to its data schema in the Thing Description.
   */
  readProperty(name) {
    let property = this.properties.get(name);
    if (!property) {
      console.error(`No property called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    return property.read();
  }

  /**
   * Write Property.
   *
   * @param {string} name The name of the property to write.
   * @param {any} value The property value to write.
   * @returns {Promise<void>} A Promise that resolves once the property has been
   *   written successfully.
   */
  async writeProperty(name, value) {
    let property = this.properties.get(name);
    if (!property) {
      console.error(`No property called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    const result = await property.write(value);
    if (property.observable === true && property.writeOnly !== true) {
      await this.emitPropertyChange(name, value);
    }
    return result;
  }

  /**
   * Emit a property change to observers.
   *
   * @param {string} name The name of the property that changed.
   * @param {any} [value] The new property value. If omitted, it is read from the property handler.
   * @returns {Promise<void>} A Promise that resolves once the change has been emitted.
   */
  async emitPropertyChange(name, value) {
    const property = this.properties.get(name);
    if (!property) {
      console.error(`No property called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    if (property.writeOnly === true || property.observable !== true) {
      console.error(
        'Tried to emit a property change for a non-observable or write-only property',
      );
      throw new Error('InternalError');
    }
    const data = value === undefined ? await property.read() : value;
    if (!property.valueSchema.validate(data)) {
      console.error('Tried to emit a property change with an invalid value');
      throw new Error('InternalError');
    }
    this.#lastPropertyChangeTimestamp = Math.max(
      Date.now(),
      this.#lastPropertyChangeTimestamp + 1,
    );
    this.emit(
      'propertyChanged',
      name,
      data,
      new Date(this.#lastPropertyChangeTimestamp).toISOString(),
    );
  }

  /**
   * Emit an Event to subscribers.
   *
   * @param {string} name The name of the EventAffordance that occurred.
   * @param {any} [data] The event data.
   * @throws {Error} Throws NotFoundError for an unknown event or InternalError
   *   when data does not conform to the event's data schema.
   */
  emitEvent(name, data) {
    const event = this.events.get(name);
    if (!event) {
      console.error(`No event called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    if (!event.dataSchema.validate(data)) {
      console.error(`Tried to emit invalid data for event ${name}`);
      throw new Error('InternalError');
    }

    this.#lastEventTimestamp = Math.max(
      Date.now(),
      this.#lastEventTimestamp + 1,
    );
    this.emit(
      'eventEmitted',
      name,
      data,
      new Date(this.#lastEventTimestamp).toISOString(),
    );
  }

  /**
   * Read All Properties.
   *
   * @returns {Promise<Record<string, any>>} The current values keyed by property name.
   */
  async readAllProperties() {
    const readableProperties = [...this.properties.entries()].filter(
      ([, property]) => property.writeOnly !== true,
    );
    const values = await Promise.all(
      readableProperties.map(async ([name]) => [
        name,
        await this.readProperty(name),
      ]),
    );
    return Object.fromEntries(values);
  }

  /**
   * Write Multiple Properties.
   *
   * @param {Record<string, any>} values The property values keyed by property name.
   * @returns {Promise<void>} A Promise that resolves once all properties have been
   *   written successfully.
   */
  async writeMultipleProperties(values) {
    if (
      values === null ||
      typeof values !== 'object' ||
      Array.isArray(values)
    ) {
      throw new Error('BadRequest');
    }

    const entries = Object.entries(values);
    for (const [name, value] of entries) {
      const property = this.properties.get(name);
      if (!property) {
        console.error(`No property called ${name} could be found`);
        throw new Error('NotFoundError');
      }
      if (property.readOnly === true) {
        throw new Error('BadRequest');
      }
      property.validateWrite(value);
    }

    for (const [name, value] of entries) {
      await this.writeProperty(name, value);
    }
  }

  /**
   * Invoke Action.
   *
   * @param {string} name The name of the action to invoke.
   * @param {any} input The action input.
   * @returns {Promise<any>} A Promise resolving to the output of the action,
   *   conforming to the output data schema.
   *
   */
  async invokeAction(name, input) {
    let action = this.actions.get(name);
    if (!action) {
      console.error(`No action called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    return action.invoke(input);
  }

  /**
   * Invoke an asynchronous action.
   *
   * @param {string} name The name of the action to invoke.
   * @param {any} input The action input.
   * @returns {ActionStatus & {href: string}} The initial status of the action request.
   */
  invokeActionAsync(name, input) {
    let action = this.actions.get(name);
    if (!action) {
      console.error(`No action called ${name} could be found`);
      throw new Error('NotFoundError');
    }
    return action.invokeAsync(input);
  }

  /**
   * Get the status of an action request.
   *
   * @param {string} name The name of the action.
   * @param {string} actionID The ID of the action request.
   * @returns {ActionStatus} The current status.
   * @throws {Error} Throws NotFoundError if the action or request does not exist.
   */
  queryAction(name, actionID) {
    const action = this.actions.get(name);
    const status = action?.query(actionID);
    if (!status) {
      throw new Error('NotFoundError');
    }
    return status;
  }

  /**
   * Cancel an action request.
   *
   * @param {string} name The name of the action.
   * @param {string} actionID The ID of the action request.
   * @throws {Error} Throws NotFoundError if the action or request does not exist.
   */
  cancelAction(name, actionID) {
    const action = this.actions.get(name);
    if (!action) {
      throw new Error('NotFoundError');
    }
    action.cancel(actionID);
  }

  /**
   * Get the statuses of all action requests, grouped by action name.
   *
   * @returns {Record<string, Array<ActionStatus>>} The current statuses.
   */
  queryAllActions() {
    /** @type {Record<string, Array<ActionStatus>>} */
    const statuses = {};
    for (const [name, action] of this.actions) {
      statuses[name] = action.queryAll();
    }
    return statuses;
  }
}

export default Thing;
