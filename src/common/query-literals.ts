const QUERY_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const MAXIMUM_QUERY_RESULTS = 200;
const MAXIMUM_QUERY_PAGE = 10_000;
const MAXIMUM_MINOR_VERSION = 75;

/**
 * Escapes a value so it stays inside a QuickBooks query string literal.
 * Intuit uses backslash escapes for quotes and backslashes.
 * @param value - The untrusted value to place inside quotes
 * @returns The escaped literal contents, without surrounding quotes
 * @throws {Error} When the value contains control characters
 */
export function escapeQueryLiteral(value: string): string {
	// Check if the value contains control characters
	if (CONTROL_CHARACTERS.test(value)) throw new Error('Query value contains control characters');

	// Replace the backslashes and quotes with their escaped counterparts
	return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Accepts a field name that can be interpolated into a query without changing its structure.
 * @param field - The field name from a query builder
 * @returns The same field name when it is a dotted identifier
 * @throws {Error} When the field contains query syntax
 */
export function assertQueryIdentifier(field: string): string {
	// Check if the field is a safe identifier
	if (!QUERY_IDENTIFIER.test(field)) throw new Error('Query field is not a safe identifier');

	// Return the field name
	return field;
}

/**
 * Accepts a sort direction of ASC or DESC.
 * @param direction - The requested sort direction
 * @returns The direction when it is allowed
 * @throws {Error} When the direction is anything else
 */
export function assertSortDirection(direction: string): 'ASC' | 'DESC' {
	// Check if the direction is allowed
	if (direction === 'ASC' || direction === 'DESC') return direction;

	// Throw an error if the direction is not allowed
	throw new Error('Query sort direction must be ASC or DESC, received: ' + direction);
}

/**
 * Accepts a positive integer inside an inclusive upper bound.
 * @param value - The number to check
 * @param maximum - The largest allowed value
 * @returns The same number when it is a safe integer
 * @throws {Error} When the number is not an integer in range
 */
export function assertPositiveInteger(value: number, maximum: number): number {
	// Check if the value is a safe integer
	if (!Number.isInteger(value) || value < 1 || value > maximum) throw new Error('Query option is outside the allowed range');

	// Return the value
	return value;
}

// Export constants to be used throughout the API
export { MAXIMUM_MINOR_VERSION, MAXIMUM_QUERY_PAGE, MAXIMUM_QUERY_RESULTS };
