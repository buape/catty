export class ModelRunError extends Error {
	constructor(
		reason: "error" | "aborted",
		transport: boolean,
		retried: boolean
	) {
		const summary =
			reason === "aborted"
				? "The model run was cancelled."
				: transport
					? "The model connection failed and the run stopped."
					: "The model request failed and the run stopped."
		super(
			`${summary} ${reason === "error" && retried ? "Automatic retries did not recover the run. " : ""}Earlier tool actions may have completed. Check their results before retrying.`
		)
		this.name = "ModelRunError"
	}

	static fromMessages(messages: unknown[], retried: boolean) {
		const final = messages.findLast(
			(message) =>
				message &&
				typeof message === "object" &&
				"role" in message &&
				message.role === "assistant"
		)
		if (
			!final ||
			typeof final !== "object" ||
			!("stopReason" in final) ||
			(final.stopReason !== "error" && final.stopReason !== "aborted")
		)
			return undefined
		const detail =
			"errorMessage" in final && typeof final.errorMessage === "string"
				? final.errorMessage
				: ""
		return new ModelRunError(
			final.stopReason,
			/\b(?:EPROTO|ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b|TLS handshake|connection (?:lost|reset|refused)|network error|timed? ?out/i.test(
				detail
			),
			retried
		)
	}
}
