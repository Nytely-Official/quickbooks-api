// External Imports
import { TinyEmitter } from 'tiny-emitter';
import * as jose from 'jose';

// Internal Imports
import {
	Endpoints,
	AuthScopes,
	GrantType,
	type Token,
	type TokenResponse,
	type IdToken,
	type IdTokenClaims,
	type UserProfile,
	type ExchangeCodeOptions,
	QuickbooksError,
	Environment,
	APIUrls,
	IntuitFaultType,
	type IntuitErrorData,
} from '../../types/types';
import { ApiClient } from '../api/api-client';
import { isSafePathSegment } from '../../common/path-segment';

// Constants
const CURRENT_SERIALIZATION_HEADER = 'QBOAUTHTOKEN2';
const LEGACY_SERIALIZATION_HEADER = 'QBOAUTHTOKEN';
const CURRENT_INITIALIZATION_VECTOR_BYTES = 12;
const LEGACY_INITIALIZATION_VECTOR_BYTES = 16;
const SALT_BYTES = 16;
const CURRENT_KEY_DERIVATION_ITERATIONS = 600_000;
const LEGACY_KEY_DERIVATION_ITERATIONS = 100_000;
const MINIMUM_SECRET_KEY_LENGTH = 32;
const AES_GCM_AUTHENTICATION_TAG_BITS = 128;
const AES_KEY_LENGTH_BITS = 256;
const ACCESS_TOKEN_EXPIRY_BUFFER_SECONDS = 300;
const ID_TOKEN_CLOCK_TOLERANCE_SECONDS = 60;
const JSON_WEB_KEY_SET_TIMEOUT_MILLISECONDS = 5_000;
const ID_TOKEN_SIGNING_ALGORITHM = 'RS256';
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const LOCAL_VALIDATION_ERROR: IntuitErrorData = {
	statusCode: 0,
	intuitError: [],
	intuitTID: '0-00000000-000000000000000000000000',
	type: IntuitFaultType.UnknownFault,
};

// Intuit JSON Web Key Set
let intuitJsonWebKeySet: ReturnType<typeof jose.createRemoteJWKSet> | undefined;

/**
 * Reuses one remote key set so signature checks share the cache and the request timeout.
 * @returns The Intuit JSON Web Key Set resolver
 */
function getIntuitJsonWebKeySet(): ReturnType<typeof jose.createRemoteJWKSet> {
	// Check if the Intuit JSON Web Key Set is already cached and return it
	if (intuitJsonWebKeySet) return intuitJsonWebKeySet;

	// Create the Intuit JSON Web Key Set
	intuitJsonWebKeySet = jose.createRemoteJWKSet(new URL(APIUrls.JWKS), {
		timeoutDuration: JSON_WEB_KEY_SET_TIMEOUT_MILLISECONDS,
	});

	// Return the Intuit JSON Web Key Set
	return intuitJsonWebKeySet;
}

/**
 * The Auth Provider is responsible for handling the OAuth2 flow for the application.
 * It is responsible for generating the OAuth2 URL and handling the callback.
 */
export class AuthProvider {
	/**
	 * The Serialization Header for the Auth Provider
	 */
	public readonly serializationHeader = CURRENT_SERIALIZATION_HEADER;

	/**
	 * The state and nonce from the most recent authorization URL created by this instance.
	 */
	private pendingAuthorization: { state: string; nonce?: string } | undefined;

	/**
	 * The Auth Header for the application
	 */
	public readonly authHeader: string;

	/**
	 * The Event Emitter for the Auth Provider
	 */
	private readonly eventEmitter: TinyEmitter = new TinyEmitter();

	/**
	 * Wether to automatically refresh the token when it is expired
	 */
	private autoRefresh: boolean = true;

	/**
	 * Initialize the Auth Provider
	 * @param clientId The client ID for the application *Required*
	 * @param clientSecret The client secret for the application *Required*
	 * @param redirectUri The redirect URI for the application *Required*
	 * @param scopes The scopes for the application *Required*
	 * @param token The token for the application (optional)
	 * @param environment The environment to use for the application (optional, defaults to Production)
	 */

	/**
	 *
	 * @param clientId The client ID for the application *Required*
	 * @param clientSecret The client secret for the application *Required*
	 * @param redirectUri The redirect URI for the application *Required*
	 * @param scopes The scopes for the application *Required*
	 * @param token The token for the application (optional)
	 * @param environment The environment to use for the application (optional, defaults to Production)
	 */
	constructor(
		private readonly clientId: string,
		private readonly clientSecret: string,
		private readonly redirectUri: string,
		private readonly scopes: Array<AuthScopes>,
		private token?: Token,
		private readonly environment: Environment = Environment.Production,
	) {
		// Generate the Auth Header
		this.authHeader = 'Basic ' + Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
	}

	/**
	 * Enable the Auto Refresh
	 */
	public enableAutoRefresh(): void {
		this.autoRefresh = true;
	}

	/**
	 * Disable the Auto Refresh
	 */
	public disableAutoRefresh(): void {
		this.autoRefresh = false;
	}

	/**
	 * Get the Access Token
	 * @throws {QuickbooksError} If the token is not provided
	 * @returns {string} The access token
	 */
	public async getToken(): Promise<Token> {
		// Check if the token is expired
		if (!this.token)
			throw new QuickbooksError(
				'User is not Authorized, please re-authenticate or set the token manually with the setToken method',
				await ApiClient.getIntuitErrorDetails(null),
			);

		// Assert the Realm ID
		this.assertRealmId(this.token.realmId);

		// Check if the Token is Expired and Refresh it if it is
		if (this.token.accessTokenExpiryDate < new Date() && this.autoRefresh) await this.refresh();

		// Return the Token
		return this.token;
	}

	/**
	 * Set the Token
	 * @param token The token to set
	 * @throws {QuickbooksError} If the token is not provided
	 */
	public async setToken(newToken: Token | null): Promise<void> {
		// Check if the Token is not provided, if so, clear the token and return
		if (!newToken) return (this.token = undefined);

		// Assert the Realm ID
		this.assertRealmId(newToken.realmId);

		// Update the Token
		this.token = newToken;

		// Check if the Token is Expired
		if (newToken.accessTokenExpiryDate < new Date() && this.autoRefresh) await this.refresh();
	}

	/**
	 * Generates the OAuth2 URL to get the auth code from the user
	 * @param state The state to use for the OAuth2 URL (optional, auto-generated if not provided)
	 * @param nonce The nonce to use for OpenID Connect (optional, auto-generated if SSO is enabled)
	 * @returns {URL} The OAuth2 URL to get the auth code from the user
	 */
	public generateAuthUrl(state: string = crypto.randomUUID(), nonce?: string): URL {
		// Join the scopes into a string
		const scopeUriString = this.scopes.join(' ');

		// Setup the Auth URL
		const authUrl = new URL(Endpoints.UserAuth);

		// Set the Query Params
		authUrl.searchParams.set('client_id', this.clientId);
		authUrl.searchParams.set('scope', scopeUriString);
		authUrl.searchParams.set('redirect_uri', this.redirectUri);
		authUrl.searchParams.set('response_type', 'code');
		authUrl.searchParams.set('state', state);

		// Get the issued nonce
		const issuedNonce = this.isSsoEnabled() ? (nonce ?? crypto.randomUUID()) : undefined;

		// Add nonce for OpenID Connect if SSO is enabled
		if (issuedNonce) authUrl.searchParams.set('nonce', issuedNonce);

		// Setup the pending authorization
		this.pendingAuthorization = { state, nonce: issuedNonce };

		// Return the Auth URL
		return authUrl;
	}

	/**
	 * Compares two secret values without leaking their contents through comparison timing.
	 * Different lengths return false.
	 * @param expected - The value this application stored
	 * @param received - The value returned by the caller
	 * @returns True when both values are identical
	 */
	public static secretsMatch(expected: string, received: string): boolean {
		// Encode the expected and received values
		const expectedBytes = new TextEncoder().encode(expected);
		const receivedBytes = new TextEncoder().encode(received);

		// Check if the expected and received values have different lengths and return false
		if (expectedBytes.length !== receivedBytes.length) return false;

		// Setup the difference
		let difference = 0;

		// Loop through the expected and received values and calculate the difference
		for (let index = 0; index < expectedBytes.length; index += 1) difference |= expectedBytes[index] ^ receivedBytes[index];

		// Return true if the difference is 0
		return difference === 0;
	}

	/**
	 * Exchanges an Auth Code for a Token
	 * @param code The auth code to exchange for a token
	 * @param realmId The realm ID from the OAuth callback
	 * @param nonce Optional nonce to validate the ID token (should match the one used in generateAuthUrl)
	 * @param autoFetchUserProfile Whether to automatically fetch user profile when SSO is enabled (default: true)
	 * @throws {QuickbooksError} If the token is not provided or the refresh token is expired
	 * @returns {Promise<Token>} The token
	 */
	public async exchangeCode(
		code: string,
		realmId: string,
		nonceOrOptions?: string | ExchangeCodeOptions,
		autoFetchUserProfile: boolean = true,
	): Promise<Token> {
		// Resolve the exchange code options
		const options = this.resolveExchangeCodeOptions(nonceOrOptions, autoFetchUserProfile);

		// Assert the Realm ID and Authorization State
		this.assertRealmId(realmId);
		this.assertAuthorizationState(options.state);

		// Get the issued nonce
		const issuedNonce = this.pendingAuthorization?.nonce;

		// Check if the issued nonce and options nonce do not match and throw an error
		if (issuedNonce && options.nonce && !AuthProvider.secretsMatch(issuedNonce, options.nonce))
			throw new QuickbooksError('OAuth nonce does not match the authorization request', await ApiClient.getIntuitErrorDetails(null));

		// Get the nonce
		const nonce = options.nonce ?? issuedNonce;

		// Clear the pending authorization
		this.pendingAuthorization = undefined;

		// Setup the Request Data
		const requestData = new URLSearchParams({
			redirect_uri: this.redirectUri,
			code: code,
			grant_type: GrantType.AuthorizationCode,
		});

		// Setup the Request Options
		const requestOptions: RequestInit = {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: this.authHeader,
			},
			body: requestData,
		};

		// Request the Refresh Token
		const response = await fetch(Endpoints.TokenBearer, requestOptions);

		// Check if the response is successful
		if (!response.ok) {
			// Get the error message
			const errorMessage = await response.text();

			// Throw an error
			throw new QuickbooksError(
				`Failed to exchange auth code for a token: ${errorMessage}`,
				await ApiClient.getIntuitErrorDetails(response),
			);
		}

		// Parse the response
		const data: TokenResponse = await response.json().catch(async () => {
			throw new QuickbooksError('Failed to parse the token response', await ApiClient.getIntuitErrorDetails(response));
		});

		// Clear the Current Token
		this.token = undefined;

		// Parse the token response
		const token = await this.parseTokenResponse(data, realmId, nonce, options.autoFetchUserProfile ?? true);

		// Update the Token
		this.token = token;

		// Return the token
		return token;
	}

	/**
	 * Exchanges a Refresh Token for a Token
	 * @param refreshToken The refresh token to exchange for a token
	 * @throws {QuickbooksError} If the token is not provided or the refresh token is expired
	 * @returns {Promise<Token>} The refreshed token
	 */
	public async refresh(): Promise<Token> {
		// Check if the token is provided
		if (!this.token)
			throw new QuickbooksError(
				'Token is not provided, please set the token manually with the setToken method',
				await ApiClient.getIntuitErrorDetails(null),
			);

		// Check if the refresh token is expired
		if (this.token.refreshTokenExpiryDate < new Date())
			throw new QuickbooksError('Refresh token is expired, please re-authenticate', await ApiClient.getIntuitErrorDetails(null));

		// Setup the Request Data
		const requestData = new URLSearchParams({
			refresh_token: this.token.refreshToken,
			grant_type: GrantType.RefreshToken,
		});

		// Setup the Request Options
		const requestOptions: RequestInit = {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: this.authHeader,
			},
			body: requestData,
		};

		// Request the Refresh Token
		const response = await fetch(Endpoints.TokenBearer, requestOptions);

		// Check if the response is successful
		if (!response.ok) {
			// Get the Intuit Error Details
			const errorDetails = await ApiClient.getIntuitErrorDetails(response);

			// Throw the Quickbooks Error
			throw new QuickbooksError(`Failed to refresh token`, errorDetails);
		}

		// Parse the response
		const data: TokenResponse = await response.json().catch(async () => {
			throw new QuickbooksError('Failed to parse the token response', await ApiClient.getIntuitErrorDetails(response));
		});

		// Parse the token response
		const newToken = await this.parseTokenResponse(data, this.token.realmId);

		// Update the Token
		this.token = newToken;

		// Emit the Refresh Event
		this.eventEmitter.emit('refresh', newToken);

		// Return the new token
		return newToken;
	}

	/**
	 * Revokes a Token
	 * @param token The token to revoke
	 * @throws {QuickbooksError} If the token is not provided
	 * @returns {Promise<boolean>} True if the token was revoked, false otherwise
	 */
	public async revoke(): Promise<boolean> {
		// Check if the token is provided
		if (!this.token)
			throw new QuickbooksError(
				'Token is not provided, please set the token manually with the setToken method',
				await ApiClient.getIntuitErrorDetails(null),
			);

		// Setup the Request Data
		const requestData = {
			token: this.token.refreshToken,
		};

		// Setup the Request Options
		const requestOptions: RequestInit = {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				Authorization: this.authHeader,
			},
			body: JSON.stringify(requestData),
		};

		// Request the Revoke
		const response = await fetch(Endpoints.TokenRevoke, requestOptions);

		// Check if the response is successful
		if (!response.ok) throw new QuickbooksError(`Failed to revoke token: invalid_token`, await ApiClient.getIntuitErrorDetails(response));

		// Emit the Revoke Event
		this.eventEmitter.emit('revoke', this.token);

		// Clear the Token
		this.token = undefined;

		// Return true
		return true;
	}

	/**
	 * Validates the Token
	 * @throws {QuickbooksError} If the token is not provided
	 * @returns {Promise<boolean>} True if the token is valid, false otherwise
	 */
	public async validateToken(): Promise<boolean> {
		// Check if the token is provided
		if (!this.token)
			throw new QuickbooksError(
				'Token is not provided, please set the token manually with the setToken method',
				await ApiClient.getIntuitErrorDetails(null),
			);

		// Check if the token is expired
		const tokenExpired = this.token.accessTokenExpiryDate < new Date();

		// Check if the refresh token is expired
		const refreshTokenExpired = this.token.refreshTokenExpiryDate < new Date();

		// Check if the Token and Refresh Token are expired
		if (refreshTokenExpired)
			throw new QuickbooksError('Token and Refresh Token are expired, please re-authenticate', await ApiClient.getIntuitErrorDetails(null));

		// Refresh the token if it is expired
		if (tokenExpired && this.autoRefresh)
			await this.refresh().catch((error: QuickbooksError) => {
				throw new QuickbooksError(`Failed to refresh token: ${error.message}`, error.details);
			});

		// Check if the token is expired and auto refresh is disabled
		if (tokenExpired && !this.autoRefresh)
			throw new QuickbooksError('Token is expired, please refresh the token', await ApiClient.getIntuitErrorDetails(null));

		// Return true if the token is valid
		return true;
	}

	/**
	 * Serializes the Token
	 * @param secretKey The secret key to use for the serialization
	 * @throws {QuickbooksError} If the secret key is not provided or the token is not provided
	 * @returns {string | undefined} The serialized token
	 */
	public async serializeToken(secretKey: string): Promise<string | undefined> {
		// Assert the secret key
		await this.assertSecretKey(secretKey);

		// Check if the token is not provided
		if (!this.token)
			throw new QuickbooksError(
				'Token is not provided, please set the token manually with the setToken method',
				await ApiClient.getIntuitErrorDetails(null),
			);

		// Get the salt and initialization vector
		const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
		const initializationVector = crypto.getRandomValues(new Uint8Array(CURRENT_INITIALIZATION_VECTOR_BYTES));

		// Encode and derive the key
		const tokenData = new TextEncoder().encode(JSON.stringify(this.token));
		const cryptoKey = await this.deriveKey(secretKey, salt, 'encrypt', CURRENT_KEY_DERIVATION_ITERATIONS);

		// Encrypt the token
		const encrypted = await crypto.subtle
			.encrypt({ name: 'AES-GCM', iv: initializationVector, tagLength: AES_GCM_AUTHENTICATION_TAG_BITS }, cryptoKey, tokenData)
			.catch(async () => {
				throw new QuickbooksError('Token serialization failed', await ApiClient.getIntuitErrorDetails(null));
			});

		// Combine the initialization vector, salt, and encrypted token
		const combined = new Uint8Array([...initializationVector, ...salt, ...new Uint8Array(encrypted)]);

		// Convert the header and combined array to base64
		const headerBase64 = Buffer.from(this.serializationHeader).toString('base64');
		const combinedBase64 = Buffer.from(combined).toString('base64');

		// Return the serialized token
		return `${headerBase64}:${combinedBase64}`;
	}

	/**
	 * Deserializes the Token
	 * @param serialized The serialized token to deserialize
	 * @param secretKey The secret key used for decryption
	 * @throws {QuickbooksError} If the serialized token is not valid or the secret key is not provided
	 */
	public async deserializeToken(serialized: string, secretKey: string): Promise<void> {
		// Assert the secret key
		await this.assertSecretKey(secretKey);

		// Get the separator index
		const separatorIndex = serialized.indexOf(':');

		// Check if the separator index is invalid and throw an error
		if (separatorIndex <= 0 || separatorIndex !== serialized.lastIndexOf(':'))
			throw new QuickbooksError('Invalid serialized token', await ApiClient.getIntuitErrorDetails(null));

		// Get the header string and encryption profile
		const headerString = Buffer.from(serialized.slice(0, separatorIndex), 'base64').toString('utf-8');
		const encryptionProfile = this.encryptionProfile(headerString);

		// Check if the encryption profile is invalid and throw an error
		if (!encryptionProfile) throw new QuickbooksError('Invalid serialized token', await ApiClient.getIntuitErrorDetails(null));

		// Get the combined array
		const combined = Buffer.from(serialized.slice(separatorIndex + 1), 'base64');

		// Get the salt start and ciphertext start
		const saltStart = encryptionProfile.initializationVectorBytes;
		const ciphertextStart = saltStart + SALT_BYTES;

		// Check if the combined array is too short and throw an error
		if (combined.length <= ciphertextStart)
			throw new QuickbooksError('Invalid serialized token', await ApiClient.getIntuitErrorDetails(null));

		// Get the initialization vector, salt, and ciphertext
		const initializationVector = combined.subarray(0, saltStart);
		const salt = combined.subarray(saltStart, ciphertextStart);
		const ciphertext = combined.subarray(ciphertextStart);

		// Derive the crypto key
		const cryptoKey = await this.deriveKey(secretKey, salt, 'decrypt', encryptionProfile.iterations);

		// Decrypt the ciphertext
		const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: initializationVector }, cryptoKey, ciphertext).catch(async () => {
			throw new QuickbooksError('Invalid serialized token', await ApiClient.getIntuitErrorDetails(null));
		});

		// Decode the decrypted data
		const decoded = new TextDecoder().decode(decrypted);

		// Parse the decoded data
		try {
			// Parse the decoded data
			const parsed = JSON.parse(decoded) as Token;
			const restored = this.restoreTokenTypes(parsed);

			// Assert the Realm ID
			this.assertRealmId(restored.realmId);

			// Update the Token
			this.token = restored;
		} catch (error: unknown) {
			// Check if the error is a QuickbooksError and throw it
			if (error instanceof QuickbooksError) throw error;

			// Throw an error
			throw new QuickbooksError('Invalid serialized token', await ApiClient.getIntuitErrorDetails(null));
		}
	}

	/**
	 * Adds a callback to be called when the token is refreshed
	 * @param callback The callback to call when the token is refreshed
	 */
	public onRefresh(callback: (refreshedToken: Token) => void): void {
		// Add the callback to the list of callbacks
		this.eventEmitter.on('refresh', callback);
	}

	/**
	 * Adds a callback to be called when the token is revoked
	 * @param callback The callback to call when the token is revoked
	 */
	public onRevoke(callback: (revokedToken: Token) => void): void {
		// Add the callback to the list of callbacks
		this.eventEmitter.on('revoke', callback);
	}

	/**
	 * Decodes and verifies an ID token from a JWT string using cryptographic signature verification
	 * @param idTokenString The ID token JWT string
	 * @returns {IdToken} The decoded and verified ID token
	 * @throws {QuickbooksError} If the ID token is invalid, signature verification fails, or cannot be decoded
	 * @remarks This method performs cryptographic signature verification using Intuit's JWKS endpoint.
	 * The token signature, issuer, audience, and expiration are all verified before the token is accepted.
	 * Token claims are cryptographically verified and safe for authorization decisions.
	 */
	public async decodeIdToken(idTokenString: string): Promise<IdToken> {
		try {
			// Verify the ID token
			const { payload } = await jose.jwtVerify(idTokenString, getIntuitJsonWebKeySet(), {
				issuer: APIUrls.Issuer,
				audience: this.clientId,
				algorithms: [ID_TOKEN_SIGNING_ALGORITHM],
				clockTolerance: ID_TOKEN_CLOCK_TOLERANCE_SECONDS,
			});

			// Return the decoded and verified ID token
			return { raw: idTokenString, claims: payload as IdTokenClaims };
		} catch (error: unknown) {
			// Check if the error is a QuickbooksError and throw it
			throw new QuickbooksError(this.describeIdTokenError(error), await ApiClient.getIntuitErrorDetails(null));
		}
	}

	/**
	 * Validates additional ID token claims (nonce and email verification)
	 * Note: Signature, issuer, audience, and expiration are already validated by decodeIdToken using cryptographic verification
	 * @param idToken The ID token to validate (must already be decoded and signature-verified)
	 * @param nonce Optional nonce to validate against (should match the one used in generateAuthUrl)
	 * @returns {boolean} True if the ID token claims are valid
	 * @throws {QuickbooksError} If the ID token claims are invalid
	 */
	public async validateIdToken(idToken: IdToken, nonce?: string): Promise<boolean> {
		// Get the claims from the ID token
		const claims = idToken.claims;

		// Get the nonce from the claims
		const tokenNonce = claims.nonce;

		// Intuit omits nonce from the ID token. A missing claim is covered by the signature, so it is not a mismatch.
		// A claim that is present must still match the value sent in the authorization request.
		if (nonce && tokenNonce && !AuthProvider.secretsMatch(nonce, tokenNonce))
			throw new QuickbooksError('ID token nonce does not match', LOCAL_VALIDATION_ERROR);

		// Validate the email verification
		if (claims.email && claims.email_verified !== undefined && !this.isEmailVerified(claims.email_verified))
			throw new QuickbooksError('Email is not verified', LOCAL_VALIDATION_ERROR);

		// Return true if the ID token claims are valid
		return true;
	}

	/**
	 * Retrieves the user profile from Intuit's user info endpoint
	 * This method requires an access token and is used for SSO flows
	 * @returns {Promise<UserProfile>} The user profile information
	 * @throws {QuickbooksError} If the request fails or the token is not available
	 */
	public async getUserProfile(): Promise<UserProfile> {
		// Get the access token
		const token = await this.getToken();

		// Determine the endpoint based on environment
		// If not specified, try to detect from ID token issuer, otherwise default to production
		const userInfoEndpoint = this.environment === Environment.Sandbox ? Endpoints.SandboxUserInfo : Endpoints.ProductionUserInfo;

		// Setup the Request Options
		const requestOptions: RequestInit = {
			method: 'GET',
			headers: {
				Accept: 'application/json',
				Authorization: `Bearer ${token.accessToken}`,
			},
		};

		// Request the User Profile
		const response = await fetch(userInfoEndpoint, requestOptions);

		// Check if the response is successful
		if (!response.ok) {
			// Get the error message
			const errorMessage = await response.text();

			// Throw an error
			throw new QuickbooksError(`Failed to retrieve user profile: ${errorMessage}`, await ApiClient.getIntuitErrorDetails(response));
		}

		// Parse the response
		const data: UserProfile = await response.json().catch(async () => {
			throw new QuickbooksError('Failed to parse the user profile response', await ApiClient.getIntuitErrorDetails(response));
		});

		// Return the user profile
		return data;
	}

	/**
	 * Checks if SSO (OpenID Connect) is enabled
	 * @returns {boolean} True if the openid scope is included
	 */
	public isSsoEnabled(): boolean {
		// Return true if the openid scope is included
		return this.scopes.includes(AuthScopes.OpenId);
	}

	/**
	 * Gets the current user profile if SSO is enabled
	 * This is a convenience method that returns the cached user profile from the token
	 * or fetches it if not available
	 * @returns {Promise<UserProfile | undefined>} The user profile or undefined if SSO is not enabled
	 */
	public async getCurrentUserProfile(): Promise<UserProfile | undefined> {
		// Check if SSO is enabled
		if (!this.isSsoEnabled()) return undefined;

		// Check if we have a token with user profile
		if (this.token?.userProfile) return this.token.userProfile;

		// Try to get the user profile
		try {
			const userProfile = await this.getUserProfile();
			// Cache it in the token if we have one
			if (this.token) this.token.userProfile = userProfile;

			return userProfile;
		} catch (error) {
			// If we can't get the profile, return undefined
			return undefined;
		}
	}

	/**
	 * Derives a Crypto Key
	 * @param secretKey The secret key to derive the key from
	 * @param salt The salt to derive the key from
	 * @param keyUsage The key usage for the derived key
	 * @returns {Promise<CryptoKey>} The derived key
	 */
	private async deriveKey(secretKey: string, salt: Uint8Array, keyUsage: 'encrypt' | 'decrypt', iterations: number): Promise<CryptoKey> {
		// Encode the secret key
		const keyBuffer = new TextEncoder().encode(secretKey);

		// Setup the encryption algorithm
		const encryptionAlgorithm: Pbkdf2Params = { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' };

		// Import the key material
		const keyMaterial = await crypto.subtle.importKey('raw', keyBuffer, 'PBKDF2', false, ['deriveKey']);

		// Derive the key
		return crypto.subtle.deriveKey(encryptionAlgorithm, keyMaterial, { name: 'AES-GCM', length: AES_KEY_LENGTH_BITS }, false, [keyUsage]);
	}

	/**
	 * Parses the Token Response
	 * @param response The token response to parse
	 * @param realmId The realm ID for the token
	 * @param nonce Optional nonce to validate the ID token
	 * @param autoFetchUserProfile Whether to automatically fetch user profile when SSO is enabled
	 * @returns {Promise<Token>} The parsed token
	 */
	private async parseTokenResponse(
		response: TokenResponse,
		realmId: string,
		nonce?: string,
		autoFetchUserProfile: boolean = true,
	): Promise<Token> {
		// Calculate the New Expiry Data
		const newRefreshTokenExpiryDate = new Date(Date.now() + response.x_refresh_token_expires_in * 1000);

		// Calculate the Expiry Date for the Access Token with a 5 minute buffer
		const accessTokenExpiryDate = new Date(Date.now() + (response.expires_in - ACCESS_TOKEN_EXPIRY_BUFFER_SECONDS) * 1000);

		// Parse the Token
		const parsedToken: Token = {
			tokenType: response.token_type,
			refreshToken: response.refresh_token,
			refreshTokenExpiryDate: newRefreshTokenExpiryDate,
			accessToken: response.access_token,
			accessTokenExpiryDate: accessTokenExpiryDate,
			realmId: realmId,
		};

		// Check if there is no Id token and return the parsed token
		if (!response.id_token) return parsedToken;

		/**
		 * Handle ID Token if present.
		 * When OpenID is requested, a failed signature, issuer, audience, or nonce check rejects the login.
		 * Accounting-only exchanges still continue without storing an unverified ID token.
		 */

		// Decode the ID token
		const idToken = await this.decodeIdToken(response.id_token).catch((error: unknown) => {
			// Check if SSO is enabled and throw the error
			if (this.isSsoEnabled()) throw error;

			// Return null
			return null;
		});

		// Check if the ID token is not valid and return the parsed token
		if (!idToken) return parsedToken;

		// Validate the ID token
		const isValid = await this.validateIdToken(idToken, nonce).catch((error: unknown) => {
			// Check if SSO is enabled and throw the error
			if (this.isSsoEnabled()) throw error;

			// Return false
			return false;
		});

		// Check if the ID token is not valid and return the parsed token
		if (!isValid) return parsedToken;

		// Store the ID token only after validation succeeds
		parsedToken.idToken = idToken;

		// Check if Auto Fetch User Profile is disable or SSO is not enabled and return the parsed token
		if (!autoFetchUserProfile || !this.isSsoEnabled()) return parsedToken;

		// Temporarily set the token to fetch user profile
		const tempToken = this.token;

		// Update the token
		this.token = parsedToken;

		// Get the user profile
		const userProfile = await this.getUserProfile().catch(() => null);

		// Check if the user profile is not available and return the parsed token
		if (!userProfile) {
			// Restore the token
			this.token = tempToken;

			// Return the parsed token
			return parsedToken;
		}

		// Update the token
		parsedToken.userProfile = userProfile;

		// Restore the token
		this.token = tempToken;

		// Return the parsed token
		return parsedToken;
	}

	/**
	 * Restores the Token Types
	 * @param parsedToken The parsed token to restore
	 * @returns {Token} The restored token
	 */
	private restoreTokenTypes(parsedToken: Token): Token {
		// Restore the token types
		return {
			...parsedToken,
			accessTokenExpiryDate: this.parseStoredDate(parsedToken.accessTokenExpiryDate),
			refreshTokenExpiryDate: this.parseStoredDate(parsedToken.refreshTokenExpiryDate),
		};
	}

	/**
	 * Parses a date that was stored with JSON serialization.
	 * @param value - A Date or an ISO-8601 string
	 * @returns The date
	 * @throws {Error} When the value is not an ISO-8601 timestamp
	 */
	private parseStoredDate(value: Date | string): Date {
		// Check if the value is a date and not a number and return the value
		if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
		if (typeof value === 'string' && ISO_DATE_PATTERN.test(value)) return new Date(value);

		// Throw an error
		throw new Error('Stored token date is invalid');
	}

	/**
	 * Maps a serialization header to the encryption parameters that wrote it.
	 * @param header - The decoded serialization header
	 * @returns The vector length and iteration count, or undefined when the header is unknown
	 */
	private encryptionProfile(header: string): { initializationVectorBytes: number; iterations: number } | undefined {
		// Check if the header is the current serialization header and return the encryption parameters
		if (header === CURRENT_SERIALIZATION_HEADER) {
			return {
				initializationVectorBytes: CURRENT_INITIALIZATION_VECTOR_BYTES,
				iterations: CURRENT_KEY_DERIVATION_ITERATIONS,
			};
		}

		// Check if the header is the legacy serialization header and return the encryption parameters
		if (header === LEGACY_SERIALIZATION_HEADER) {
			return {
				initializationVectorBytes: LEGACY_INITIALIZATION_VECTOR_BYTES,
				iterations: LEGACY_KEY_DERIVATION_ITERATIONS,
			};
		}

		// Return undefined
		return undefined;
	}

	/**
	 * Rejects a realm id that could change the API request path.
	 * The check is synchronous so setToken still stores a valid token before its first await.
	 * @param realmId - The company id from the OAuth callback or a stored token
	 * @throws {QuickbooksError} When the realm id is not a single safe path segment
	 */
	private assertRealmId(realmId: string): void {
		// Check if the realm id is a safe path segment and return
		if (isSafePathSegment(realmId)) return;

		// Throw an error
		throw new QuickbooksError('Realm id is not safe to use in a request path', LOCAL_VALIDATION_ERROR);
	}

	/**
	 * Rejects a secret that is too short to use as token encryption key material.
	 * @param secretKey - The caller-supplied secret
	 * @throws {QuickbooksError} When the secret is shorter than 32 characters
	 */
	private async assertSecretKey(secretKey: string): Promise<void> {
		// Check if the secret key is at least 32 characters long and return
		if (secretKey.length >= MINIMUM_SECRET_KEY_LENGTH) return;

		// Throw an error
		throw new QuickbooksError('Secret key must be at least 32 characters long', await ApiClient.getIntuitErrorDetails(null));
	}

	/**
	 * Resolves the historical positional arguments and the options object.
	 * @param nonceOrOptions - A nonce string, or the exchange options
	 * @param autoFetchUserProfile - The positional profile flag
	 * @returns The normalized options
	 */
	private resolveExchangeCodeOptions(
		nonceOrOptions: string | ExchangeCodeOptions | undefined,
		autoFetchUserProfile: boolean,
	): ExchangeCodeOptions {
		// Check if the nonce or options is a string and return the normalized options
		if (typeof nonceOrOptions === 'string') return { nonce: nonceOrOptions, autoFetchUserProfile };

		// Check if the nonce or options is not provided and return the normalized options
		if (!nonceOrOptions) return { autoFetchUserProfile };

		// Return the normalized options
		return {
			state: nonceOrOptions.state,
			nonce: nonceOrOptions.nonce,
			autoFetchUserProfile: nonceOrOptions.autoFetchUserProfile ?? autoFetchUserProfile,
		};
	}

	/**
	 * Requires the callback state to match the authorization URL created by this instance.
	 * Does nothing when this instance did not create an authorization URL.
	 * @param state - The state returned on the redirect
	 * @throws {QuickbooksError} When the state is missing or does not match
	 */
	private assertAuthorizationState(state: string | undefined): void {
		// Get the pending state
		const pendingState = this.pendingAuthorization?.state;

		// Check if the pending state is not provided and return
		if (!pendingState) return;

		// Check if the state is provided and the pending state matches the state and return
		if (state && AuthProvider.secretsMatch(pendingState, state)) return;

		// Throw an error
		throw new QuickbooksError('OAuth state does not match the authorization request', LOCAL_VALIDATION_ERROR);
	}

	/**
	 * Accepts Intuit's boolean or string email verification claim.
	 * @param emailVerified - The email_verified claim
	 * @returns True when the claim says the email is verified
	 */
	private isEmailVerified(emailVerified: boolean | string): boolean {
		// Check if the email verified is true and return true
		if (emailVerified === true || emailVerified === 'true') return true;

		// Return false
		return false;
	}

	/**
	 * Describes an ID token verification failure without including the token.
	 * @param error - The error thrown by jose
	 * @returns A stable error message
	 */
	private describeIdTokenError(error: unknown): string {
		// Check if the error is a JWTExpired and return the error message
		if (error instanceof jose.errors.JWTExpired) return 'ID token has expired';

		// Check if the error is a JWSSignatureVerificationFailed and return the error message
		if (error instanceof jose.errors.JWSSignatureVerificationFailed)
			return 'ID token signature verification failed - token may be forged or tampered with';

		// Check if the error is a JWTClaimValidationFailed and return the error message
		if (error instanceof jose.errors.JWTClaimValidationFailed) return `ID token claim validation failed: ${error.claim} - ${error.reason}`;

		// Check if the error is a JWTInvalid and return the error message
		if (error instanceof jose.errors.JWTInvalid) return 'ID token is invalid';

		// Return the error message
		return 'Failed to decode and verify ID token';
	}
}
