import type { common } from "@essence-lang/interfaces"

// A typed Match Handler's Expressions outside its body, in source order. They
// are a literal Matcher's value, each by-value member of a Record Matcher,
// the same of each alternative, and the Guard. Every walker into `body` must
// reach these too.

type Handler = common.typed.MatchNode["handlers"][number]

export function typedHandlerExpressions(
	handler: Handler,
): Array<common.typed.ExpressionNode> {
	return [
		...(handler.alternatives ?? [handler]).flatMap((test) => [
			test.literal,
			...Object.values(test.memberLiterals ?? {}),
		]),
		handler.guard,
	].filter((expression) => expression !== null)
}
