// Imports
import { plainToInstance, type ClassConstructor } from 'class-transformer';

// Set of blocked property names
const BLOCKED_PROPERTY_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Copies a JSON value without keys that can change an object's prototype.
 * @param value - The value to copy
 * @param seen - Objects already stripped, We do not want cyclic recursion bugs :3
 * @returns A copy with dangerous keys removed at every level
 */
function stripDangerousKeys(value: unknown, seen: WeakSet<object>): unknown {
	// Check if the value does not exist or is not an object and return the value
	if (!value || typeof value !== 'object') return value;

	// Check if the value is a Date and return a new formatted Date
	if (value instanceof Date) return new Date(value.getTime());

	// Check if the value has already been seen and return undefined
	if (seen.has(value)) return undefined;

	// Add the value to the seen set
	seen.add(value);

	// Check if the value is an array and return a new array with the dangerous keys removed
	if (Array.isArray(value)) return value.map((item) => stripDangerousKeys(item, seen));

	// Setup the sanitized object
	const sanitized: Record<string, unknown> = {};

	// Loop through the keys and add the dangerous keys to the sanitized object
	for (const key of Object.keys(value)) {
		// Check if the key is a blocked property and continue
		if (BLOCKED_PROPERTY_NAMES.has(key)) continue;

		// Add the key to the sanitized object
		sanitized[key] = stripDangerousKeys((value as Record<string, unknown>)[key], seen);
	}

	// Return the sanitized object
	return sanitized;
}

/**
 * Converts a plain API object into a class instance after removing prototype-polluting keys.
 * @param entityClass - The class to instantiate
 * @param plain - The plain object returned by the API
 * @returns The class instance
 */
export function toInstance<Entity>(entityClass: ClassConstructor<Entity>, plain: object): Entity {
	// Strip the dangerous keys and return the instance
	return plainToInstance(entityClass, stripDangerousKeys(plain, new WeakSet()) as object);
}

/**
 * Copies own properties onto a target without assigning prototype-polluting keys.
 * @param target - The object that receives the properties
 * @param source - The object whose own properties are copied
 */
export function assignOwnProperties(target: object, source: object | null | undefined): void {
	// Check if the source does not exist or is not an object and return
	if (!source || typeof source !== 'object') return;

	// Loop through the keys and add the dangerous keys to the target
	for (const key of Object.keys(source)) {
		// Check if the key is a blocked property and continue
		if (BLOCKED_PROPERTY_NAMES.has(key)) continue;

		// Add the key to the target
		(target as Record<string, unknown>)[key] = (source as Record<string, unknown>)[key];
	}
}
