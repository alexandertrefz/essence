// The data the boundary between Essence and JavaScript is spelled in. The
// compiler writes Descriptors in `@essence-lang/compiler/embed/describe`, and
// the interpreter reads them. A bundle's bridge hands the interpreter the
// bundle's own runtime. See "Descriptors" in
// packages/compiler/src/embed/DEVELOPMENT.md.

// An Essence value as JavaScript holds it, opaque on purpose: its Type key is
// the bundle's, not the reading process's.
export type EssenceValue = object

// The bundle's own runtime as a host calls into it. Each constructor tags its
// value with that bundle's Type key.
export type RuntimeBridge = {
	typeKey: symbol
	// What a Record built as a distinct Type carries its identities under.
	distinctKey: symbol
	case: (tag: string, payload?: Record<string, EssenceValue>) => EssenceValue
	integer: (value: number | bigint) => EssenceValue
	rational: (numerator: bigint, denominator: bigint) => EssenceValue
	string: (value: string) => EssenceValue
	boolean: (value: boolean) => EssenceValue
	list: (items: Array<EssenceValue>) => EssenceValue
	record: (fields: Record<string, EssenceValue>) => EssenceValue
	// Present only where the boundary names a Dictionary. The builder answers the
	// position of a repeated key instead of a Dictionary. See "Conditional doors"
	// in packages/compiler/src/embed/DEVELOPMENT.md.
	dictionary?: (
		entries: Array<[EssenceValue, EssenceValue]>,
	) => EssenceValue | number
	dictionaryEntries?: (
		dictionary: EssenceValue,
	) => Array<[EssenceValue, EssenceValue]>
	// Present only where the boundary names a Future or a Started. `future` calls
	// its Function at every start, and `futureAnswer` waits for either kind.
	future?: (run: (context: FutureContext) => unknown) => EssenceValue
	futureContext?: () => FutureContext
	futureAnswer?: (work: EssenceValue, context: FutureContext) => unknown
	// Present only where the graph names a capability. `installHost` takes the
	// host's own built as plain Records, and one a Module defines as the host
	// wrote it. `seededRandomness` takes a String.
	installHost?: (capabilities: Record<string, unknown>) => void
	seededRandomness?: (seed: EssenceValue) => EssenceValue
}

// The context one run of a Future belongs to, as `Future.ts` declares it. Spelled
// out, since the half that reads a bridge back may not name the runtime.
export type FutureContext = {
	signal: AbortSignal
	controller: AbortController
}

// A Type as the marshaller needs it, JSON all the way down. `shown` is the Type
// as `printType` writes it, for refusals. Refinements and Aliases are unwrapped.
export type Descriptor =
	| { kind: "integer"; shown: string }
	| { kind: "rational"; shown: string }
	| { kind: "string"; shown: string }
	| { kind: "boolean"; shown: string }
	| { kind: "list"; of: Descriptor; shown: string }
	// A `Map`'s two slots, described independently.
	| { kind: "dictionary"; key: Descriptor; value: Descriptor; shown: string }
	// `distinct` holds a distinct Record's identities as the emitted JavaScript
	// spells them, which a Record built at the boundary carries. `capability`
	// names a capability's Type, which a declaration file names too.
	| {
			kind: "record"
			members: Members
			distinct?: Array<string>
			capability?: string
			shown: string
	  }
	// `Optional`'s two Cases, which JavaScript spells `T | undefined`.
	| { kind: "optional"; of: Descriptor; shown: string }
	| { kind: "union"; arms: Array<Descriptor>; shown: string }
	// Work not yet run, and one run of it: a `Promise` of what it holds, allowed
	// only as an answer, as the marshaller decides.
	| { kind: "future"; of: Descriptor; shown: string }
	| { kind: "started"; of: Descriptor; shown: string }
	| CaseDescriptor
	| FunctionDescriptor
	// A recursive Type. Each `back` inside `body` with the same `name` stands
	// for the whole of it again. A name is one Type across a Module, so any
	// `recursive` node of that name answers a `back`.
	| { kind: "recursive"; name: string; body: Descriptor; shown: string }
	| { kind: "back"; name: string; shown: string }
	// A Type with no mapping, carrying the sentence that says why.
	| { kind: "refused"; why: string; shown: string }

export type CaseDescriptor = {
	kind: "case"
	// The tag as the emitted JavaScript spells it, such as
	// `./Geometry.es#Shape#Circle`.
	tag: string
	// The Choice as declared, which a host's `$case` writes.
	choice: string
	name: string
	// Whether this is a Case of the builtin `Optional`, spelled by absence rather
	// than by a `$case`.
	optional: boolean
	// Whether every Case of this Choice has an empty payload, so each is spelled by
	// its bare name. All or nothing per Choice. See "Members and Cases" in
	// packages/compiler/src/embed/DEVELOPMENT.md.
	unitChoice: boolean
	payload: Members
	shown: string
}

// The members of a Record or a Case payload. `optional` absent means required.
// `fill` is a payload default's value, built at the boundary. See "Members and
// Cases" in packages/compiler/src/embed/DEVELOPMENT.md.
export type Members = Record<
	string,
	{ of: Descriptor; optional?: true; fill?: Fill }
>

// A payload default's literal as data. Numbers are decimal text, since JSON
// holds no bigint.
export type Fill =
	| { kind: "integer"; value: string }
	| { kind: "rational"; numerator: string; denominator: string }
	| { kind: "string"; value: string }
	| { kind: "boolean"; value: boolean }
	| { kind: "list"; items: Array<Fill> }
	| { kind: "record"; members: Record<string, Fill> }
	| { kind: "case"; tag: string; payload: Record<string, Fill> | null }

export type FunctionDescriptor = {
	kind: "function"
	// `optional` marks a Parameter with a default. Absent means required.
	// `lazy` marks one the Module reads through a Function of no Arguments.
	parameters: Array<{
		label: string | null
		of: Descriptor
		optional?: true
		lazy?: true
	}>
	returns: Descriptor
	shown: string
}

// A whole Module: each export, what it is, and the name the bundle binds it
// under.
export type ModuleDescriptor = {
	exports: Record<string, ExportDescriptor>
	// Each of the host's own capabilities the graph names in `from host { …
	// }`, by its Type. A prebuilt bundle builds a host's capabilities against
	// it, with no compiler at hand. Absent where the graph names none.
	capabilities?: Record<string, Descriptor>
	// The capabilities the graph's Modules define, sorted. The bundle holds
	// their Types and builds them itself. Absent where it defines none.
	defines?: Array<string>
}

export type ExportDescriptor =
	| { kind: "constant"; emitted: string; of: Descriptor }
	| { kind: "function"; emitted: string; of: FunctionDescriptor }
	// An Overload set binds a refusal, since a JavaScript value carries no Types to
	// pick an Overload by. Each Overload binds its own name.
	| { kind: "overloaded"; overloads: Array<OverloadDescriptor> }
	| ChoiceDescriptor
	| NamespaceDescriptor

// A Choice binds nothing, so the Descriptor offers one constructor per Case.
// Where a Namespace of that name is exported, they ride on it instead.
export type ChoiceDescriptor = {
	kind: "choice"
	name: string
	cases: Array<CaseDescriptor>
}

export type NamespaceDescriptor = {
	kind: "namespace"
	emitted: string
	// The Namespace as declared, which qualifies its members in an Error. An
	// export may use an Alias' name.
	name: string
	properties: Record<string, { emitted: string; of: Descriptor }>
	methods: Record<string, NamespaceMethod>
	// The constructors of a same-named Choice, beside the Methods.
	cases?: Array<CaseDescriptor>
}

export type NamespaceMethod =
	| { kind: "function"; emitted: string; of: FunctionDescriptor }
	| { kind: "overloaded"; overloads: Array<OverloadDescriptor> }

export type OverloadDescriptor = {
	// `from__overload$1`, the name the bundle binds this Overload under.
	name: string
	emitted: string
	// The line a refusal lists it as, rendered by `printSignature`.
	signature: string
	// The signature, for a declaration file to spell each Overload.
	of: FunctionDescriptor
}

// A Type the Module exports under its own name, or a Protocol with a null `of`.
// Kept apart from `ModuleDescriptor`, since nothing at run time reads one.
export type DeclaredType = {
	name: string
	of: Descriptor | null
}
