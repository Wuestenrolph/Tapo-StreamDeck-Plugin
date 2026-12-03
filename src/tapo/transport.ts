/** An authenticated, encrypted channel to a Tapo device. */
export interface Transport {
	readonly name: string;
	login(): Promise<void>;
	/** Sends a JSON request string and returns the decrypted JSON response string. */
	send(request: string): Promise<string>;
}
