// Imports
import express, { type Request, type Response } from 'express';
import { AuthProvider, Environment, ApiClient, AuthScopes, Invoice, InvoiceOptions, InvoiceStatus } from './src/app';

// Constants
const MAIN_OAUTH_FLOW = 'qb_oauth';
const TEST_OAUTH_FLOW = 'qb_test_oauth';
const OAUTH_COOKIE_MAX_AGE_SECONDS = 600;
const SANDBOX_SCOPES = [
	AuthScopes.Payment,
	AuthScopes.Accounting,
	AuthScopes.OpenId,
	AuthScopes.Profile,
	AuthScopes.Email,
	AuthScopes.Phone,
	AuthScopes.Address,
];

/**
 * Stores an OAuth value in an HttpOnly cookie for the callback request.
 * @param response - The redirect response
 * @param name - The cookie name
 * @param value - The cookie value
 */
function appendOAuthCookie(response: Response, name: string, value: string): void {
	response.append(
		'Set-Cookie',
		`${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${OAUTH_COOKIE_MAX_AGE_SECONDS}`,
	);
}

/**
 * Builds the cookie name for one login flow.
 * @param flowName - The flow prefix
 * @param cookieKind - Whether the cookie stores state or nonce
 * @returns The cookie name
 */
function oauthCookieName(flowName: string, cookieKind: 'state' | 'nonce'): string {
	return `${flowName}_${cookieKind}`;
}

/**
 * Expires an OAuth cookie.
 * @param response - The callback response
 * @param name - The cookie name
 */
function clearOAuthCookie(response: Response, name: string): void {
	response.append('Set-Cookie', `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

/**
 * Reads one cookie from the request header.
 * @param request - The incoming request
 * @param name - The cookie name
 * @returns The decoded cookie value
 */
function readCookie(request: Request, name: string): string | undefined {
	// Get the cookie header
	const cookieHeader = request.headers.cookie;

	// Check if the cookie header is not provided and return undefined
	if (!cookieHeader) return undefined;

	// Split the cookie header into parts
	for (const part of cookieHeader.split(';')) {
		// Get the separator index
		const separatorIndex = part.indexOf('=');

		// Check if the separator index is -1 and continue
		if (separatorIndex === -1) continue;

		// Get the key
		const key = part.slice(0, separatorIndex).trim();

		// Check if the key is not the name and continue
		if (key !== name) continue;

		// Return the decoded cookie value
		return decodeURIComponent(part.slice(separatorIndex + 1).trim());
	}

	// Return undefined
	return undefined;
}

/**
 * Reads a single query-string value.
 * @param value - The Express query value
 * @returns The first string value
 */
function queryValue(value: unknown): string | undefined {
	// Check if the value is a string and the length is greater than 0 and return the value
	if (typeof value === 'string' && value.length > 0) return value;

	// Check if the value is an array and the first element is a string and the length is greater than 0 and return the first element
	if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) return value[0];

	// Return undefined
	return undefined;
}

/**
 * Checks the OAuth callback state against the cookie set before the redirect.
 * @param request - The callback request
 * @param response - The callback response
 * @returns The checked callback values, or undefined when the response was already sent
 */
function readCheckedCallback(
	request: Request,
	response: Response,
	flowName: string,
): { code: string; realmId: string; state: string; nonce?: string } | undefined {
	// Get the code, realmId, state, and expected state
	const code = queryValue(request.query.code);
	const realmId = queryValue(request.query.realmId);
	const state = queryValue(request.query.state);
	const expectedState = readCookie(request, oauthCookieName(flowName, 'state'));

	// Check if the code, realmId, state, or expected state is not provided or the secrets do not match and return undefined
	if (!code || !realmId || !state || !expectedState || !AuthProvider.secretsMatch(expectedState, state)) {
		// Send a 400 error and return undefined
		response.status(400).send('Invalid authorization callback');

		// Return undefined
		return undefined;
	}

	// Get the nonce
	const nonce = readCookie(request, oauthCookieName(flowName, 'nonce'));

	// Clear the state and nonce cookies
	clearOAuthCookie(response, oauthCookieName(flowName, 'state'));
	clearOAuthCookie(response, oauthCookieName(flowName, 'nonce'));

	// Return the code, realmId, state, and nonce
	return { code, realmId, state, nonce };
}

/**
 * Remembers the state and nonce from an authorization URL, then redirects the browser.
 * @param response - The response that starts the redirect
 * @param authUrl - The Intuit authorization URL
 */
function redirectToAuthorization(response: Response, authUrl: URL, flowName: string): void {
	// Get the state and nonce from the authorization URL
	const state = authUrl.searchParams.get('state');
	const nonce = authUrl.searchParams.get('nonce');

	// Check if the state is not provided and send a 500 error and return
	if (!state) {
		response.status(500).send('Authorization state was not created');
		return;
	}

	// Append the state cookie
	appendOAuthCookie(response, oauthCookieName(flowName, 'state'), state);

	// Append the nonce cookie if provided
	if (nonce) appendOAuthCookie(response, oauthCookieName(flowName, 'nonce'), nonce);

	// Redirect to the authorization URL
	response.redirect(authUrl.toString());
}

/**
 * Creates an AuthProvider for the sandbox example.
 * @param redirectUri - The redirect URI registered with Intuit
 * @returns The provider that must also complete the code exchange
 */
function createAuthProvider(redirectUri: string): AuthProvider {
	return new AuthProvider(
		process.env.QB_CLIENT_ID!,
		process.env.QB_CLIENT_SECRET!,
		redirectUri,
		SANDBOX_SCOPES,
		undefined,
		Environment.Sandbox,
	);
}

// Initialize the Express App
const app = express();
const port = process.env.PORT || 3000;

// The same provider must create the authorization URL and exchange the code, so the saved state and nonce can be checked.
const authProvider = createAuthProvider(process.env.REDIRECT_URI!);
let testAuthProvider: AuthProvider | undefined;

// Auth endpoint to initiate OAuth flow
app.get('/test-token', (_req: Request, res: Response) => {
	// Create the test authentication provider
	testAuthProvider = createAuthProvider('http://localhost:3000/generate-test-token');

	// Redirect to the authorization URL
	redirectToAuthorization(res, testAuthProvider.generateAuthUrl(), TEST_OAUTH_FLOW);
});

// Auth endpoint to initiate OAuth flow
app.get('/auth', (_req: Request, res: Response) => {
	redirectToAuthorization(res, authProvider.generateAuthUrl(), MAIN_OAUTH_FLOW);
});

// Callback endpoint for OAuth response
app.get('/auth-code', async (req: Request, res: Response) => {
	try {
		// Read the checked callback
		const callback = readCheckedCallback(req, res, MAIN_OAUTH_FLOW);

		// Check if the callback is not provided and return
		if (!callback) return;

		// Exchange authorization code for tokens.
		// state and nonce must match the authorization URL created by this same provider.
		await authProvider.exchangeCode(callback.code, callback.realmId, { state: callback.state, nonce: callback.nonce });

		// Log the progress
		console.log('Exchanged code for tokens');

		// Example: Get user profile if SSO is enabled
		if (authProvider.isSsoEnabled()) await authProvider.getCurrentUserProfile();

		// Refresh the Token
		await authProvider.refresh();

		// Log the progress
		console.log('Refreshed token');

		// Initialize API Client with the authenticated provider
		const apiClient = new ApiClient(authProvider, Environment.Sandbox);

		// Find a Customer by ID
		const { customer: foundCustomer } = await apiClient.customers.getCustomerById('1');

		// Check if the customer was found
		if (!foundCustomer) {
			console.log('Customer with ID "1" not found, skipping customer update example');
		} else {
			// Log the progress
			console.log(`Got found customer ${foundCustomer?.BillAddr?.PostalCode}`);

			// Change the Customer Postal Code
			if (foundCustomer.BillAddr) {
				foundCustomer.BillAddr.PostalCode = '94326';

				// Save the Customer
				await foundCustomer.save();

				// Log the progress
				console.log(`Reloaded customer ${foundCustomer?.BillAddr?.PostalCode}`);
			} else {
				console.log('Customer does not have a billing address, skipping address update');
			}
		}

		// Example: Get invoices using the authenticated client
		const invoices = await apiClient.invoices.getAllInvoices();

		// Log the progress
		console.log('Got invoices');

		// Get the Invoices Due Today
		const dueInvoices = await apiClient.invoices.getInvoicesByDueDate(new Date());

		// Log the progress
		console.log('Got due invoices');

		// Setup the Custom Query Builder
		const customQueryBuilder = (await apiClient.invoices.getQueryBuilder()).setSearchOptions({
			orderBy: { field: 'DueDate', direction: 'DESC' },
			maxResults: 10,
		});

		// Log the progress
		console.log('Got custom query builder');

		// Advanced query using raw query builder
		const customQuery = await apiClient.invoices.rawInvoiceQuery(customQueryBuilder);

		// Log the progress
		console.log('Got custom query');

		// Get the First Invoice
		const firstInvoice = invoices.results[0];

		// Check if the First Invoice is Invalid and Return
		if (!firstInvoice || !firstInvoice.Id) {
			res.status(400).send('No invoices found');
			return;
		}

		// Example: Get invoice by ID
		const { invoice: foundInvoice } = await apiClient.invoices.getInvoiceById(firstInvoice.Id);

		// Log the progress
		console.log('Got found invoice');

		// Example: Get invoices for a date range
		const invoicesForDateRange = await apiClient.invoices.getInvoicesForDateRange(new Date('2024-01-01'), new Date('2024-01-31'));

		// Log the progress
		console.log('Got invoices for date range');

		// Example: Get updated invoices
		const updatedInvoices = await apiClient.invoices.getUpdatedInvoices(new Date('2024-01-01'));

		// Log the progress
		console.log('Got updated invoices');

		// Setup the List of Invoices
		const paginatedInvoices: Array<Invoice> = [];

		// Setup the has Next Page Boolean
		let hasNextPage = true;

		// Setup the Page Number
		let page = 1;

		// Example: Get all invoices (with search options and pagination)
		while (hasNextPage) {
			// 	Setup the Invoice
			const invoiceOptions: InvoiceOptions = {
				searchOptions: {
					maxResults: 100,
					page: page,
					orderBy: { field: 'Id', direction: 'DESC' },
				},
			};
			// Get the Invoices
			const searchResponse = await apiClient.invoices.getAllInvoices(invoiceOptions);

			// Add the Invoices to the List
			paginatedInvoices.push(...searchResponse.results);

			// Check if there is a next page
			hasNextPage = searchResponse.hasNextPage === true;

			// Log the progress
			console.log(`Got paginated invoices [${page}]`);

			// Increment the Page Number
			page++;
		}

		// Get the list of Paid Invoice
		const paidInvoices = await apiClient.invoices.getAllInvoices({ status: InvoiceStatus.Paid });

		// Example: Get all estimates
		const estimates = await apiClient.estimates.getAllEstimates();

		// Log the progress
		console.log('Got estimates');

		// Example: Get all estimates for a date range
		const estimatesForDateRange = await apiClient.estimates.getEstimatesForDateRange(new Date('2025-01-01'), new Date('2025-01-31'));

		// Log the progress
		console.log('Got estimates for date range');

		// Example: Get updated estimates
		const updatedEstimates = await apiClient.estimates.getUpdatedEstimates(new Date('2025-01-09'));

		// Log the progress
		console.log('Got updated estimates');

		// Example: Get estimate by ID
		const firstEstimate = estimates.results[0];

		if (!firstEstimate?.Id) {
			res.status(400).send('No estimates found');
			return;
		}

		const { estimate: foundEstimate } = await apiClient.estimates.getEstimateById(firstEstimate.Id);

		// Log the progress
		console.log('Got found estimate');

		// Example: Serialize the Token
		const serialized = await authProvider.serializeToken(process.env.SECRET_KEY!);

		// Log the progress
		console.log('Serialized token');

		// Example: Deserialize the Token
		await authProvider.deserializeToken(serialized!, process.env.SECRET_KEY!);

		// Log the progress
		console.log('Deserialized token');

		// Example: Get the Token
		await authProvider.getToken();

		// Log the progress
		console.log('Got token');

		// Example: Revoke the Token
		const revoked = await authProvider.revoke();

		// Log the progress
		console.log('Revoked token');

		// Return the Data
		res.json({
			invoices,
			paidInvoices,
			firstInvoice,
			foundInvoice,
			invoicesForDateRange,
			updatedInvoices,
			paginatedInvoices,
			dueInvoices,
			customQuery,
			estimates,
			estimatesForDateRange,
			updatedEstimates,
			foundEstimate,
			revoked,
		});
	} catch (error) {
		// Log the Error
		console.error('Auth callback error:', error);

		// Send the Error
		res.status(500).send('Authentication failed');
	}
});

// Callback endpoint for OAuth response
app.get('/generate-test-token', async (req: Request, res: Response): Promise<void> => {
	// Check if the test authentication provider is not provided and send a 400 error and return
	if (!testAuthProvider) {
		res.status(400).send('Start the test login at /test-token');
		return;
	}

	try {
		// Read the checked callback
		const callback = readCheckedCallback(req, res, TEST_OAUTH_FLOW);

		// Check if the callback is not provided and return
		if (!callback) return;

		// Exchange authorization code for tokens on the provider that created this login.
		await testAuthProvider.exchangeCode(callback.code, callback.realmId, { state: callback.state, nonce: callback.nonce });

		// Refresh the Token
		await testAuthProvider.refresh();

		// Example: Serialize the Token. The raw access and refresh tokens stay on the server.
		const serialized = await testAuthProvider.serializeToken(process.env.SECRET_KEY!);

		res.send({ serialized });
	} catch (error) {
		// Log the Error
		console.error('Auth callback error:', error);

		// Send the Error
		res.status(500).send('Authentication failed');
	}
});

// Start the Server
app.listen(port, () => {
	// Log the Server is Running
	console.log(`Server running on port ${port}`);
});
