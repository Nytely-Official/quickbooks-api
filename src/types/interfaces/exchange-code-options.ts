/**
 * Options for completing an OAuth authorization code exchange.
 */
export interface ExchangeCodeOptions {
	/**
	 * The state value returned on the redirect. Required when this AuthProvider created the authorization URL.
	 */
	state?: string;

	/**
	 * The nonce sent with the authorization request. Used to bind the ID token to that request.
	 */
	nonce?: string;

	/**
	 * Whether to fetch the OpenID user profile after a verified ID token. Defaults to true.
	 */
	autoFetchUserProfile?: boolean;
}
