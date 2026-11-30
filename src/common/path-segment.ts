const MAXIMUM_PATH_SEGMENT_LENGTH = 64;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Returns the value when it can be placed in a URL path without changing the target.
 * Rejects empty values, traversal, and query or fragment characters.
 * @param value - The path segment to check
 * @returns The same value when it is safe
 * @throws {Error} When the value is missing or contains unsafe characters
 */
export function requireSafePathSegment(value: string | undefined): string {
	// Check if the value is safe
	if (value && value.length <= MAXIMUM_PATH_SEGMENT_LENGTH && SAFE_PATH_SEGMENT.test(value)) return value;

	// Throw an error if the value is not safe
	throw new Error('Resource id is not safe to use in a request path');
}

/**
 * Checks whether a value can be placed in a URL path without changing the target.
 * @param value - The path segment to check
 * @returns True when the value is a single safe path segment
 */
export function isSafePathSegment(value: string): boolean {
	// Check if the value is safe
	return value.length <= MAXIMUM_PATH_SEGMENT_LENGTH && SAFE_PATH_SEGMENT.test(value);
}
