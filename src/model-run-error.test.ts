import { expect, test } from "bun:test"
import { ModelRunError } from "./model-run-error"

const failed = {
	role: "assistant",
	stopReason: "error",
	content: [],
	errorMessage: "EPROTO: TLS handshake failed; private provider detail"
}

test("reports a terminal connection failure without copying provider details", () => {
	const error = ModelRunError.fromMessages([failed], true)
	expect(error?.message).toContain("model connection failed")
	expect(error?.message).toContain("Automatic retries did not recover")
	expect(error?.message).toContain("Earlier tool actions may have completed")
	expect(error?.message).not.toContain("private provider detail")
})

test("distinguishes cancellation from failure and empty success", () => {
	expect(
		ModelRunError.fromMessages([{ ...failed, stopReason: "aborted" }], true)
			?.message
	).toContain("cancelled")
	expect(
		ModelRunError.fromMessages(
			[failed, { role: "assistant", stopReason: "stop", content: [] }],
			true
		)
	).toBeUndefined()
})
