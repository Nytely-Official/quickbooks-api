// Import the Query Builder
import { type CustomerOptions, Customer } from '../../../../types/types';
import { CustomerAPI } from '../customer-api';
import { toInstance } from '../../../../common/safe-assign';

/**
 * Retrieves a customer by their ID from the Customer API.
 *
 * This asynchronous function constructs a query using the customer ID and optional search
 * configurations to build the request URL. It sends a GET request, formats the response, and
 * returns the first matching customer. QuickBooks returns an empty query when the id does not exist,
 * and this method resolves with `customer: null` in that case. A failed HTTP request still throws.
 *
 * @param id - The unique identifier of the customer.
 * @param options - Optional search configurations to refine the query.
 *
 * @returns A Promise that resolves to the retrieved customer, or null when QuickBooks has no match.
 *
 * @throws {QuickbooksError} When QuickBooks rejects the request.
 */
export async function getCustomerById(
	this: CustomerAPI,
	id: string,
	options: CustomerOptions = {},
): Promise<{ customer: Customer | null; intuitTID: string }> {
	// Get the Query Builder
	const queryBuilder = await this.getQueryBuilder();

	// Setup ID Filter
	queryBuilder.whereId(id);

	// Setup the Search Options (if provided)
	if (options.searchOptions) queryBuilder.setSearchOptions(options.searchOptions);

	// Setup the URL
	const url = queryBuilder.build();

	// Get the Customer
	const { responseData, intuitTID } = await this.apiClient.runRequest(url, { method: 'GET' });

	// Check if the Response Failed to find an Customer
	if (!responseData) return { customer: null, intuitTID };

	// Format the Response
	const customers = await this.formatResponse(responseData);

	// Convert the Customer to a Class
	const customer = customers[0] ? toInstance(Customer, customers[0]) : null;

	// Check if the Customer is valid and set the API Client
	if (customer) customer.setApiClient(this.apiClient);

	// Return the Customer with Intuit TID
	return {
		customer,
		intuitTID,
	};
}
