// Imports
import { DeepKeys, Query, SearchOptions } from '../../../types/types';
import {
	assertPositiveInteger,
	assertQueryIdentifier,
	assertSortDirection,
	escapeQueryLiteral,
	MAXIMUM_MINOR_VERSION,
	MAXIMUM_QUERY_PAGE,
	MAXIMUM_QUERY_RESULTS,
} from '../../../common/query-literals';

// Constants
const DEFAULT_QUERY_PAGE = 1;

/**
 * Builds a QuickBooks query URL with escaped values and an encoded query parameter.
 */
export abstract class BaseQueryBuilder<T> {
	/**
	 * The Search Options
	 */
	public searchOptions: SearchOptions<T> = {} as SearchOptions<T>;

	/**
	 * The Where Clauses
	 */
	protected whereClauses: Array<string> = new Array();

	/**
	 * Constructor
	 * @param endpoint - The Endpoint
	 * @param baseQuery - The Base Query
	 */
	constructor(
		protected readonly endpoint: string,
		protected readonly baseQuery: Query,
	) {}

	/**
	 * Where ID
	 * @param id - The ID
	 * @returns The Query Builder
	 */
	public whereId(id: string): this {
		this.whereComparison('id', '=', id);
		return this;
	}

	/**
	 * Where Last Updated After
	 * @param date - The Date
	 * @returns The Query Builder
	 */
	public whereLastUpdatedAfter(date: Date): this {
		this.whereComparison('MetaData.LastUpdatedTime', '>', date.toISOString());
		return this;
	}

	/**
	 * Where Last Updated Before
	 * @param date - The Date
	 * @returns The Query Builder
	 */
	public whereLastUpdatedBefore(date: Date): this {
		this.whereComparison('MetaData.LastUpdatedTime', '<', date.toISOString());
		return this;
	}

	/**
	 * Where Created After
	 * @param date - The Date
	 * @returns The Query Builder
	 */
	public whereCreatedAfter(date: Date): this {
		this.whereComparison('MetaData.CreateTime', '>', date.toISOString());
		return this;
	}

	/**
	 * Where Created Before
	 * @param date - The Date
	 * @returns The Query Builder
	 */
	public whereCreatedBefore(date: Date): this {
		this.whereComparison('MetaData.CreateTime', '<', date.toISOString());
		return this;
	}

	/**
	 * Set the Search Options
	 * @param options - The Search Options
	 * @returns The Query Builder
	 */
	public setSearchOptions(options: SearchOptions<T>): this {
		this.searchOptions = options;
		return this;
	}

	/**
	 * Build the Query
	 * @returns The URL
	 */
	public build(): string {
		// Setup the query
		let query = this.baseQuery.toString();

		// Check if the where clauses are set and add the where clauses to the query
		if (this.whereClauses.length > 0) query += ` where ${this.whereClauses.join(' and ')}`;

		// Build the search options
		const options = this.buildSearchOptions();

		// Check if the options are set and add the options to the query
		if (options.length > 0) query += ` ${options}`;

		// Return the query
		return `${this.endpoint}/query?query=${encodeURIComponent(query)}`;
	}

	/**
	 * Builds the query URL for one page without changing the caller's search options.
	 * @param page - The 1-based page to request
	 * @returns The query URL
	 */
	public buildForPage(page: number): string {
		// Keep the caller's options intact while the temporary page is queried
		const callerSearchOptions = this.searchOptions;
		this.searchOptions = { ...callerSearchOptions, page };

		// Try to build the query and return it
		try {
			// Build the query and return it
			return this.build();
		} finally {
			// Restore the caller's search options
			this.searchOptions = callerSearchOptions;
		}
	}

	/**
	 * Builds the query URL for the page after the current search options.
	 * @returns The query URL for the following page
	 */
	public buildForNextPage(): string {
		const currentPage = this.searchOptions.page || DEFAULT_QUERY_PAGE;
		return this.buildForPage(currentPage + 1);
	}

	/**
	 * Adds a comparison whose field and value cannot break out of the query.
	 * @param field - The query field
	 * @param operator - The comparison operator
	 * @param value - The value placed inside a string literal
	 */
	protected whereComparison(field: string, operator: '>' | '<' | '=', value: string): void {
		// Check if the field is a safe identifier and escape the value
		const safeField = assertQueryIdentifier(field);
		const safeValue = escapeQueryLiteral(value);

		// Add the where clause to the where clauses
		this.whereClauses.push(`${safeField} ${operator} '${safeValue}'`);
	}

	/**
	 * Builds the Search Options
	 * @returns The Search Options
	 */
	protected buildSearchOptions(): string {
		// Setup the options array
		const options: Array<string> = new Array();

		// Check if the order by is set and add the order by to the options
		if (this.searchOptions.orderBy) {
			// Get the field and direction
			const field = assertQueryIdentifier(String(this.searchOptions.orderBy.field));
			const direction = assertSortDirection(this.searchOptions.orderBy.direction);

			// Add the order by to the options
			options.push(`orderby ${field} ${direction}`);
		}

		// Check if the page and max results are set and add the start position to the options
		if (this.searchOptions.page && this.searchOptions.maxResults) {
			// Get the page and max results
			const page = assertPositiveInteger(this.searchOptions.page, MAXIMUM_QUERY_PAGE);
			const maxResults = assertPositiveInteger(this.searchOptions.maxResults, MAXIMUM_QUERY_RESULTS);

			// Calculate the start position
			const startPosition = (page - 1) * maxResults + 1;

			// Add the start position to the options
			options.push(`startposition ${startPosition}`);
		}

		// Check if the page is set and max results is not set and add the start position to the options
		if (this.searchOptions.page && !this.searchOptions.maxResults) assertPositiveInteger(this.searchOptions.page, MAXIMUM_QUERY_PAGE);

		// Check if the max results is set and add the max results to the options
		if (this.searchOptions.maxResults)
			options.push(`maxresults ${assertPositiveInteger(this.searchOptions.maxResults, MAXIMUM_QUERY_RESULTS)}`);

		// Check if the minor version is set and add the minor version to the options
		if (this.searchOptions.minorVersion) {
			// Get the minor version
			const minorVersion = assertPositiveInteger(Number(this.searchOptions.minorVersion), MAXIMUM_MINOR_VERSION);

			// Add the minor version to the options
			options.push(`minorversion ${minorVersion}`);
		}

		// Return the options joined by a space
		return options.join(' ');
	}

	/**
	 * Adds a date comparison for a known field.
	 * @param field - The date field
	 * @param date - The date to compare
	 * @param operator - The comparison operator
	 */
	protected addDateFilter(field: DeepKeys<T>, date: Date, operator: '>' | '<' | '='): void {
		this.whereComparison(String(field), operator, date.toISOString());
	}
}
