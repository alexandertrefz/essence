import type {
	BooleanType,
	CaseType,
	Conformance,
	DerivedEquatableDescriptor,
	DispatchCase,
	Documentation,
	ErrorType,
	ExposedMethod,
	RationalType,
	FunctionType,
	GenericAliasType,
	GenericName,
	IntegerType,
	DictionaryType,
	ListLength,
	ListType,
	ListStep,
	NamespaceType,
	Position,
	ProtocolType,
	RecordType,
	RefinementType,
	StringType,
	Type,
	UnionType,
} from "./index"

// #region Program & Sections

export type Program = {
	nodeType: "Program"
	// Null out of the enricher, since the linker attaches both Module
	// sections. Only a dependency's export surface says what an entry binds.
	imports: ImportSectionNode | null
	implementation: ImplementationSectionNode
	// Null in a compile that does not ask for tests, so null does not mean the
	// file wrote none.
	tests: TestsSectionNode | null
	exports: ExportSectionNode | null
	// The conformances of other Modules this one sees with no import, which
	// the linker attaches. Absent outside a Module graph.
	// See "Travelling conformances" in packages/compiler/src/modules/DEVELOPMENT.md.
	travelling?: Array<TravellingConformance>
	// The capabilities the Module defines, `from host { storage: KeyValueStore
	// }`, each with the Type it wrote. Absent where it defines none.
	definedCapabilities?: Record<string, Type>
	// The JavaScript functions the Module imports, by file. Absent where it
	// imports none.
	javascriptImports?: Array<JavaScriptImport>
	position: Position
}

// One `from javascript` group. `source` is the file's path, absolute where the
// Module has one. Each entry's `binding` is the hidden name its Function's body
// calls, and `type` the signature JavaScript is called through, all positional.
export type JavaScriptImport = {
	source: string
	entries: Array<{ name: string; binding: string; type: FunctionType }>
}

// A conformance Namespace of another Module under the name this Module's
// calls read it by. `cyclic` is set where that Module is in this one's cycle.
export type TravellingConformance = {
	name: string
	declaredName: string
	modulePath: string
	// The declaring Module as an import here would write it, for a report.
	source: string
	cyclic: boolean
}

export type ImplementationSectionNode = {
	nodeType: "ImplementationSection"
	nodes: Array<ImplementationNode>
	position: Position
}

// The enriched `tests { … }` block. An ordinary Statement in it is setup, and
// tests and suites are what a runner registers.
export type TestsSectionNode = {
	nodeType: "TestsSection"
	nodes: Array<TestsNode>
	// Where each `//?` value comment inside the section stands, each asking for
	// the value of the Statement it ends. Absent where there is none.
	valueComments?: Array<Position>
	position: Position
}

export type TestsNode = TestNode | SuiteNode | ImplementationNode

// What a test is, apart from the name it renders when it runs, so snapshots
// and stored counterexamples can key on it. `name` is the written template,
// each hole reduced to `{name}` or `{}`. `suitePath` holds the same for every
// enclosing suite, outermost first. `testIdentityKey` appends a table row's
// index.
export type TestIdentity = {
	// Null where the Program is no Module.
	modulePath: string | null
	suitePath: Array<string>
	name: string
}

// `skipped "reason"`, on the item or on a suite covering it. `position` is
// the Modifier that set it.
export type TestSkip = {
	reason: string
	position: Position
}

// A test or benchmark with its Modifiers read. `focused`, `skipped` and
// `tags` include what every enclosing suite says.
export type TestNode = {
	nodeType: "Test"
	form: "test" | "benchmark"
	identity: TestIdentity
	// The name as an Expression, worked out where the test runs.
	name: StringValueNode | InterpolatedStringValueNode
	// Its own tags and every enclosing suite's, outermost first, without
	// repeats.
	tags: Array<string>
	skipped: TestSkip | null
	// Where `focused` was written, on this item or a suite covering it.
	focused: Position | null
	// The rows of a table test. Each row runs as a test of its own, and the
	// name is worked out with the row bound.
	table: TestTableNode | null
	properties: TestPropertiesNode | null
	// How many cases this property runs when the command line does not say.
	// Only a synthesized contract goal sets it.
	cases: number | null
	// Set on a goal the compiler wrote for a declaration's contract.
	contract?: true
	// The capabilities its `with` hands the host for the body.
	host: Array<TestHostBinding>
	body: Array<ImplementationNode>
	keywordPosition: Position
	position: Position
}

// The rows of a table test, each typed against the Parameter's Type.
// `binding` is the name a row is bound to: the Parameter's own, or a compiler
// name where it wrote a Pattern.
export type TestTableNode = {
	nodeType: "TestTable"
	rows: Array<ExpressionNode>
	binding: string
	type: Type
	// The Constants a Pattern Parameter desugars into. They stand apart from
	// the body because the test's name reads them too.
	bindings: Array<ImplementationNode>
	position: Position
}

// The Parameters of a property test, each with the generator its Type
// calls for.
export type TestPropertiesNode = {
	nodeType: "TestProperties"
	parameters: Array<TestPropertyNode>
	position: Position
}

// One generated Parameter. `name` is what the body binds and what a
// counterexample is reported under.
export type TestPropertyNode = {
	nodeType: "TestProperty"
	name: string
	type: Type
	generator: TestGenerator
	position: Position
}

// How to build a value of one Type and shrink a failing one, as data, so one
// interpreter in the test runtime owns both. See "Test generators" in
// DEVELOPMENT.md.
export type TestGenerator =
	| { kind: "boolean" }
	| { kind: "integer" }
	| { kind: "rational" }
	| { kind: "string" }
	| { kind: "list"; item: TestGenerator }
	// Keys and values drawn independently. Duplicate keys collapse as in
	// `Dictionary.of`, under `keyConformance`, the key Type's own Equatable
	// witness. It is absent only for a bare `Dictionary`.
	| {
			kind: "dictionary"
			key: TestGenerator
			value: TestGenerator
			keyConformance?: Conformance
	  }
	| { kind: "record"; members: Array<TestGeneratorMember> }
	// `tag` is the `Choice#Case` spelling a Case value carries at run time.
	| { kind: "case"; tag: string; members: Array<TestGeneratorMember> }
	| { kind: "union"; members: Array<TestGenerator> }
	// A recursive Type: `body` builds one unfolding, and each `recurse` with
	// the same `name` inside it builds another. The runtime bounds the depth.
	| { kind: "recursive"; name: string; body: TestGenerator }
	| { kind: "recurse"; name: string }
	// A refinement. `checks` are its conjuncts as Boolean Expressions of
	// `binding`, and they always decide. `narrowing` only lets the generator
	// build common values rather than draw and discard them.
	| {
			kind: "refined"
			name: string
			base: TestGenerator
			binding: string
			checks: Array<ExpressionNode>
			narrowing: TestNarrowing
	  }
	// A Namespace's own `Generatable` conformance, as the calls
	// `Team.generate(from <binding>)` and `<shrinkBinding>::<Team>shrink()`. The
	// call names the Namespace, since another may write its own `shrink`.
	| {
			kind: "generated"
			name: string
			binding: string
			call: ExpressionNode
			shrinkBinding: string
			shrink: ExpressionNode
	  }

export type TestGeneratorMember = { name: string; generator: TestGenerator }

// What a recognised predicate says about the values worth drawing. An
// Integer bound is spelled in digits, since a JSON number can not hold every
// bigint.
export type TestNarrowing = {
	atLeast?: string
	atMost?: string
	notEqualTo?: Array<string>
	// Lists and Strings, counted in items and in characters.
	minimumLength?: number
	maximumLength?: number
}

// One `name = value` of a test's or a suite's `with`, its value typed against
// the capability the name binds.
export type TestHostBinding = {
	name: string
	value: ExpressionNode
	position: Position
}

// `suite "name" MODIFIER* { … }`, with its Modifiers read as a test's are.
export type SuiteNode = {
	nodeType: "Suite"
	identity: TestIdentity
	name: StringValueNode | InterpolatedStringValueNode
	tags: Array<string>
	skipped: TestSkip | null
	focused: Position | null
	// Its `with`, which covers its setup and every test inside it.
	host: Array<TestHostBinding>
	nodes: Array<TestsNode>
	keywordPosition: Position
	position: Position
}

export type ImportSectionNode = {
	nodeType: "ImportSection"
	entries: Array<ImportNode>
	position: Position
}

// `runtime` says whether the emitted JavaScript binds this name. A Type
// Alias, a Protocol, a Choice and a Case do not. `source` is the specifier as
// written, and `modulePath` the canonical path it resolved to, if any.
export type ImportNode = {
	nodeType: "Import"
	name: string
	alias: string | null
	source: string
	modulePath: string | null
	runtime: boolean
	// Whether `modulePath` is in this Module's import cycle, whose Module
	// bodies run in an order the source does not state.
	cyclic: boolean
	// What the entry bound, the member or else the Type, for a Hover.
	type: Type | null
	// Whether the name is a Constant or a Variable, whose value its own Module
	// wrote and validated.
	writtenValue: boolean
	position: Position
}

export type ExportSectionNode = {
	nodeType: "ExportSection"
	entries: Array<ExportNode>
	position: Position
}

// A `source` makes the entry forward the name another Module publishes,
// which `modulePath` names. Both are null for a declaration of this Module.
export type ExportNode = {
	nodeType: "Export"
	name: string
	alias: string | null
	source: string | null
	modulePath: string | null
	runtime: boolean
	// What the entry publishes, for a Hover. Null on a re-export.
	type: Type | null
	// The provided Methods a Namespace declared here offers a host, set only
	// in an `embed` compile.
	exposed?: Array<ExposedMethod>
	position: Position
}

export type ImplementationNode = ExpressionNode | StatementNode

// #endregion

// #region Expressions

export type ExpressionNode =
	| MethodInvocationNode
	| FunctionInvocationNode
	| ValueNode
	| LookupNode
	| IdentifierNode
	| SelfNode
	| CombinationNode
	| MatchNode
	| DefineNode
	| CaseValueNode
	| StartNode
	| CompleteNode
	| RefusedValueNode
	| MemberPathNode
	| ExistentialValueNode

// A value put in an `any P` box where it is admitted, with the witness of its
// own Type. The enricher writes it, and no source spells it. See
// "Existentials" in packages/compiler/src/enricher/DEVELOPMENT.md.
export interface ExistentialValueNode {
	nodeType: "ExistentialValue"
	value: ExpressionNode
	conformance: Conformance
	// Set where a whole List or Dictionary is admitted: each item or value is
	// boxed, one step per level, and `conformance` is the items' own.
	each?: Array<BoxedStep>
	position: Position
	// The `any P`, or the List or Dictionary of them `each` admits it at.
	type: Type
}

// A level of a container whose parts a box goes around: a List's items, or a
// Dictionary's values.
export type BoxedStep = "items" | "values"

// `.price` or `.address.city`: a Function of one Parameter that reads those
// members. Each step is typed as the member it reads, and the Simplifier
// writes the Function out. See "Member paths" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export interface MemberPathNode {
	nodeType: "MemberPath"
	// The Type the first step reads off, the Function's one Parameter.
	rootType: Type
	steps: Array<IdentifierNode>
	position: Position
	type: FunctionType
}

// A value the Parser refused, such as `primes[0]`, or a Namespace the enricher
// refused as a value. It is typed as an Error, so no reader of it reports
// again. See "Refused values" in DEVELOPMENT.md.
export interface RefusedValueNode {
	nodeType: "RefusedValue"
	base: ExpressionNode
	position: Position
	type: ErrorType
}

// `start expr`, typed as the `Started<Value>` of the operand's
// `Future<Value>`. It suspends nothing, so it may stand anywhere.
export interface StartNode {
	nodeType: "Start"
	expression: ExpressionNode
	position: Position
	type: Type
}

// `complete expr`, typed as the `Value` its operand answers with. It suspends
// the body it stands in, which makes that a completing body.
export interface CompleteNode {
	nodeType: "Complete"
	expression: ExpressionNode
	position: Position
	type: Type
}

// `choice` carries the Choice's Union Type and `caseName` the CaseType, so a
// cursor may land on either half. `choice` is null for the bare form. An
// unknown Choice or Case types the node as an Error.
export interface CaseValueNode {
	nodeType: "CaseValue"
	choice: IdentifierNode | null
	caseName: IdentifierNode
	value: ExpressionNode | null
	position: Position
	type: CaseType | ErrorType
}

export interface MethodInvocationNode {
	nodeType: "MethodInvocation"
	base: ExpressionNode
	member: {
		name: string
		position: Position
	}
	arguments: Array<ArgumentNode>
	position: Position
	namespace: {
		name: string
		type: NamespaceType
	}
	type: Type
	overloadedMethodIndex: number | null
	conformances: Array<Conformance>
	// The Parameters this call wrote no Argument for, indexed over the
	// callee's full signature, receiver included.
	omittedParameterIndices: Array<number>
	// What the call bound its callee's Type Parameters to, receiver's
	// included. The conversion pass reads a Parameter at these. Absent where
	// it bound none.
	bindings?: Record<GenericName, Type>
	// Set only where the call resolves to a generic Choice's derived
	// Equatable.
	derivedDescriptor?: DerivedEquatableDescriptor
	// Set only where the receiver is a Record with a declared member that
	// does not compare or print structurally. It lists the routed members in
	// declaration order, matching the hidden trailing conformance Arguments.
	derivedMembers?: Array<string>
	// Set where a Union-typed receiver resolves per member Type. `namespace`
	// and `overloadedMethodIndex` then hold placeholders.
	dispatch: Array<DispatchCase> | null
	// Set on the `toRational` the enricher calls on an Integer where a Rational
	// is declared, which no source wrote.
	widened?: true
}

export interface FunctionInvocationNode {
	nodeType: "FunctionInvocation"
	name: ExpressionNode
	arguments: Array<ArgumentNode>
	position: Position
	type: Type
	overloadedMethodIndex: number | null
	conformances: Array<Conformance>
	// The Parameters this call left out, indexed over the full signature.
	omittedParameterIndices: Array<number>
	// What the selected candidate bound its Type Parameters to, as on a
	// MethodInvocationNode.
	bindings?: Record<GenericName, Type>
	// Why a lone signature refused the Arguments, which the validator reports.
	// Null where the call selected a candidate or holds an Overload set.
	refusal: ArgumentRefusal | null
	// Set where the callee names a distinct Type, as `UserId(42)` does. The
	// callee is typed as the constructor, and the Simplifier writes the
	// construction out. See "Distinct Types" in
	// packages/compiler/src/enricher/DEVELOPMENT.md.
	construction?: DistinctConstruction
}

// The distinct Type a construction builds, by identity. `tags` holds what the
// value carries at run time where its base is a Record. That is its identity,
// then each distinct Type's it was declared from. It is empty for other bases.
export type DistinctConstruction = {
	identity: string
	tags: Array<string>
}

// What matching a lone signature's Arguments found, recorded by the enricher.
export type ArgumentRefusal =
	| { type: "ArityMismatch" }
	| {
			type: "ArgumentMismatch"
			mismatchedArgumentIndices: Array<number>
			// For Argument `i`, the Parameter it was paired with.
			parameterForArgument: Array<number>
			// What the other Arguments bound the callee's Type Parameters to.
			decided: Array<[GenericName, Type]>
	  }

export type ValueNode =
	| RecordValueNode
	| StringValueNode
	| InterpolatedStringValueNode
	| IntegerValueNode
	| RationalValueNode
	| BooleanValueNode
	| FunctionValueNode
	| ListValueNode
	| DictionaryValueNode

export type RecordValueNode = {
	nodeType: "RecordValue"
	declaredType: RecordType | null
	type: RecordType
	members: Record<string, ExpressionNode>
	position: Position
	// Where each member's name was written, set only on a level a dotted key
	// desugars into. `{ c with server.port = 1 }` becomes
	// `{ c with server = { c.server with port = 1 } }`.
	memberPositions?: Record<string, Position>
	// Set on a level a path key builds inside a literal merged into a default.
	// What it does not write, the default fills in. A member written whole
	// replaces instead.
	merged?: true
}

// A written value is typed as a refinement of its kind only as a Method
// receiver, so `4::squareRoot()` reaches `NonNegativeInteger`. Elsewhere it
// keeps its kind. Integer, Rational, List and Dictionary values work alike.
export type StringValueNode = {
	nodeType: "StringValue"
	value: string
	position: Position
	type: StringType | RefinementType
}

// Each hole keeps its Expression and the `Printable` Conformance that turns
// its value into text.
export type InterpolationSegmentNode =
	| { kind: "text"; value: string }
	| {
			kind: "expression"
			expression: ExpressionNode
			conformance: Conformance
	  }

export type InterpolatedStringValueNode = {
	nodeType: "InterpolatedStringValue"
	segments: Array<InterpolationSegmentNode>
	position: Position
	type: StringType
}

export type IntegerValueNode = {
	nodeType: "IntegerValue"
	value: string
	position: Position
	type: IntegerType | RefinementType
}

export type RationalValueNode = {
	nodeType: "RationalValue"
	numerator: string
	denominator: string
	position: Position
	type: RationalType | RefinementType
	// Set where an Integer was written and a Rational is declared.
	widened?: true
}

// Never refined, since no `where` clause may be written on a Boolean.
export type BooleanValueNode = {
	nodeType: "BooleanValue"
	value: boolean
	position: Position
	type: BooleanType
}

export type FunctionValueNode = {
	nodeType: "FunctionValue"
	value: FunctionDefinitionNode
	position: Position
	type: FunctionType
	// Set where the enricher wrote the literal for a Function named at a
	// Function Type, as `shown` in `[1, 2]::map(shown)`. Nothing of it is
	// written, so no editor feature shows its Parameters. See "Functions as
	// values at a Function Type" in packages/compiler/src/enricher/DEVELOPMENT.md.
	instantiation?: true
}

export type ListValueNode = {
	nodeType: "ListValue"
	values: Array<ExpressionNode>
	position: Position
	type: ListType | RefinementType
}

export type DictionaryEntryNode = {
	key: ExpressionNode
	value: ExpressionNode
	position: Position
}

export type DictionaryValueNode = {
	nodeType: "DictionaryValue"
	entries: Array<DictionaryEntryNode>
	position: Position
	type: DictionaryType | RefinementType
	// The Equatable witness the keys are compared through. Null for the empty
	// Dictionary and for an unsatisfied bound. An update's key list has none,
	// since the base's witness stands on the `Combination`.
	keyConformance: Conformance | null
}

export interface LookupNode {
	nodeType: "Lookup"
	base: ExpressionNode
	member: IdentifierNode
	position: Position
	type: Type
	// The Protocol that provided this member, so the rewriter reads the const
	// every conformer shares.
	providedBy?: string
	// The Case tags, in declaration order, of a derived `Enumerable::cases`,
	// which no Method answers.
	derivedCases?: Array<string>
	// The hidden conformance Parameter the member is read off, where the base
	// is a bounded Type Parameter: `T.cases()` becomes `T__conformance.cases()`.
	conformanceName?: string
	// The Namespace the member is read off, where it differs from the name
	// the base wrote, as in `Colour.cases()` with `namespace Colours for Colour`.
	namespaceName?: string
	// Set where a List Pattern's binding reads an item or the rest, which no
	// member holds. `member` then spells the step, such as `[0]`.
	listStep?: ListStep
}

export interface IdentifierNode {
	nodeType: "Identifier"
	content: string
	position: Position
	type: Type
	// Where the value this name reads was declared. Set on a written read
	// that resolved through Scope; absent for a builtin and on every Identifier
	// the compiler made up.
	declaration?: Position
	// Set where the name is a capability `from host { … }` bound, which is
	// read off the host at run time.
	host?: true
	// Set on a test body's `printed`, what the test has printed so far.
	printed?: true
}

export interface SelfNode {
	nodeType: "Self"
	position: Position
	type: Type
}

// An invalid Combination is typed as an Error.
export interface CombinationNode {
	nodeType: "Combination"
	lhs: ExpressionNode
	rhs: ExpressionNode
	position: Position
	type: Type
	// On a Dictionary update only, the Equatable witness of the base's key
	// Type.
	keyConformance?: Conformance
}

// `matcher` is the Type a Handler binds `@` to. `literal`, `memberLiterals`,
// `memberTypes` and `guard` let a Handler decline a value of that Type, so it
// can not make a Union exhaustive alone. `typedHandlerExpressions` walks them.
export interface MatchNode {
	nodeType: "Match"
	value: ExpressionNode
	handlers: Array<{
		matcher: Type
		// Where the Matcher, such as `case Integer`, was written.
		matcherPosition: Position
		literal: ExpressionNode | null
		memberLiterals: Record<string, ExpressionNode> | null
		// What a Case Matcher's payload Pattern requires of a member, keyed
		// by its dotted path from the matched value. It stays out of `matcher`,
		// which says only which Case the arm is. A narrowed `matcher` would tell
		// the validator the Case is only partly covered.
		memberTypes: Record<string, Type> | null
		// How many items each List Pattern in the Matcher asks for, keyed by
		// its dotted path from the matched value.
		listLengths: Record<string, ListLength> | null
		// The Matcher as the tree it was written as, which the validator
		// decides coverage and reachability on.
		pattern: MatcherPattern
		guard: ExpressionNode | null
		body: Array<ImplementationNode>
		// Set where the Matcher lists alternatives, as `case #Red | #Yellow`
		// does. `matcher` is then their Union, the flat test fields are null,
		// and the bindings stand in each alternative rather than in `body`.
		// See "Alternatives" in packages/compiler/src/enricher/DEVELOPMENT.md.
		alternatives?: Array<MatchAlternative>
	}>
	position: Position
	type: Type
}

// One alternative of a Handler's Matcher, with its own test. The Simplifier
// writes each out as a Handler of its own, sharing the body.
export interface MatchAlternative {
	matcher: Type
	matcherPosition: Position
	literal: ExpressionNode | null
	memberLiterals: Record<string, ExpressionNode> | null
	memberTypes: Record<string, Type> | null
	listLengths: Record<string, ListLength> | null
	pattern: MatcherPattern
	// The Constants this alternative binds, read off its own paths.
	bindings: Array<ImplementationNode>
	// The Guard read with this alternative's bindings. The Handler's own
	// `guard` is the first alternative's, which the validator walks.
	guard: ExpressionNode | null
}

// A Matcher as the tree it was written as, each part typed. The flat fields of
// a Handler say what its emitted test asks, and this says how the question is
// put together. See "Pattern trees" in
// packages/compiler/src/validator/DEVELOPMENT.md.
export type MatcherPattern =
	// Takes every value at its place: `_`, or a member bound by name.
	| { kind: "any" }
	// A Type the value has to have: `case Integer`, or `{ x: Integer }`.
	| { kind: "type"; type: Type }
	// A written value, keyed by its spelling so two writings of one value
	// compare equal.
	| { kind: "value"; key: string; type: Type }
	// Each named member's own Pattern. `within` is a written annotation the
	// value has to fit first, as in `{ origin: Point as { x = 0 } }`.
	| {
			kind: "record"
			members: Record<string, MatcherPattern>
			within: Type | null
	  }
	// A List Pattern: what each item it names has to match, from the front and,
	// after a rest, from the back. `open` says it holds a rest, and `within` is
	// as on a record.
	| {
			kind: "list"
			front: Array<MatcherPattern>
			back: Array<MatcherPattern>
			open: boolean
			within: Type | null
	  }
	// A Case, and what each payload member it names has to match.
	| {
			kind: "case"
			type: CaseType
			members: Record<string, MatcherPattern>
	  }
	// A Handler's alternatives, at its top only: the Enricher writes nested
	// alternatives out as alternatives of the whole Matcher.
	| { kind: "or"; alternatives: Array<MatcherPattern> }

// `define { as … if … as … otherwise }`, typed. `type` is the declared answer
// Type where one was written, else the Union of what the arms answer.
export interface DefineNode {
	nodeType: "Define"
	arms: Array<DefineArm>
	otherwise: DefineOtherwiseArm
	position: Position
	type: Type
	// Set where its arrow wrote the Type, which the arms are then held to as a
	// declared one.
	declared?: true
}

export type DefineArm = {
	value: ExpressionNode
	condition: ExpressionNode
	// Whether the Condition narrows something for this arm's value. See
	// "Narrowing records" in DEVELOPMENT.md.
	narrows: boolean
	// Whether its failing narrows something for the later arms.
	narrowsBelow: boolean
	position: Position
}

export type DefineOtherwiseArm = {
	value: ExpressionNode
	position: Position
}

// #endregion

// #region Statements

export type StatementNode =
	| ConstantDeclarationStatementNode
	| VariableDeclarationStatementNode
	| PatternDeclarationStatementNode
	| VariableAssignmentStatementNode
	| NamespaceDefinitionStatementNode
	| ProtocolDeclarationStatementNode
	| TypeAliasStatementNode
	| ChoiceDeclarationStatementNode
	| IfElseStatementNode
	| IfStatementNode
	| ReturnStatementNode
	| FunctionStatementNode
	| ExpectStatementNode
	| RequireStatementNode
	| RefutableConstantStatementNode

// `constant MATCHER = EXPR else { … }`. `value` names the synthesized subject
// in front of it, and the Constants the Matcher binds follow it. `otherwise`
// runs where the Matcher declines.
export interface RefutableConstantStatementNode {
	nodeType: "RefutableConstantStatement"
	value: ExpressionNode
	matcher: AssertionMatcherNode
	otherwise: Array<ImplementationNode>
	position: Position
}

// The test half of a `match` Handler, without a Guard or a body, for a
// test's `constant MATCHER = EXPR`.
export interface AssertionMatcherNode {
	matcher: Type
	// Where the Matcher, such as `#Value(row)`, was written.
	matcherPosition: Position
	literal: ExpressionNode | null
	memberLiterals: Record<string, ExpressionNode> | null
	memberTypes: Record<string, Type> | null
	listLengths: Record<string, ListLength> | null
	// Set where the Matcher lists alternatives. `matcher` is then their Union
	// and the flat test fields are null, as on a Match Handler.
	alternatives?: Array<Omit<AssertionMatcherNode, "alternatives">>
}

// `expect EXPR`. A failure is recorded and the test carries on. `matcher` is
// always null here.
export interface ExpectStatementNode {
	nodeType: "ExpectStatement"
	value: ExpressionNode
	matcher: AssertionMatcherNode | null
	snapshot: SnapshotNode | null
	position: Position
	// The questions `expect-not-boolean` offers that the value answers, which
	// the enricher asks where the value is no Boolean. Absent on a Boolean.
	answeredQuestions?: Array<string>
}

// What `matches snapshot` records: the asserted value rendered through
// `Printable`. `name` is set for a stored snapshot. `recorded` is an inline
// snapshot's text, null until the first run writes one.
export interface SnapshotNode {
	nodeType: "Snapshot"
	name: string | null
	recorded: string | null
	// Where an update writes: the recorded value, or the keyword where none
	// stands.
	valuePosition: Position
	position: Position
}

// A failing `require` ends the test, so the Constants its Matcher binds
// follow it. Where a Matcher was written, `value` names a synthesized Constant
// in front of it, so the value is computed once.
export interface RequireStatementNode {
	nodeType: "RequireStatement"
	value: ExpressionNode
	matcher: AssertionMatcherNode | null
	snapshot: SnapshotNode | null
	position: Position
	// Set where a test's `constant` without `else` lowered to this, so a
	// failure names the `constant`.
	fromConstant?: true
	// The questions `expect-not-boolean` offers that the value answers, which
	// the enricher asks where the value is no Boolean. Absent on a Boolean.
	answeredQuestions?: Array<string>
}

// `synthesized` marks a Constant no source wrote. A `binding` is one that a
// Pattern in a Parameter, a table row or a Matcher desugars into. The
// `subject` of a test's `constant MATCHER = EXPR` holds what a failure reports.
// Either borrows its Position from what the author wrote, so the debugger can
// still step over it.
export interface ConstantDeclarationStatementNode {
	nodeType: "ConstantDeclarationStatement"
	name: IdentifierNode
	value: ExpressionNode
	position: Position
	headPosition: Position
	declaredType: Type | null
	type: Type
	documentation: Documentation | null
	synthesized?: "binding" | "subject"
}

export interface VariableDeclarationStatementNode {
	nodeType: "VariableDeclarationStatement"
	name: IdentifierNode
	value: ExpressionNode
	position: Position
	headPosition: Position
	declaredType: Type | null
	type: Type
	documentation: Documentation | null
}

// `constant { width, height } = size`: a Declaration whose name is a Pattern.
// The value is computed once and each binding reads its members off it. The
// Simplifier writes it out as a hidden Constant and one Declaration per
// binding. See "Pattern declarations" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export interface PatternDeclarationStatementNode {
	nodeType: "PatternDeclarationStatement"
	kind: "constant" | "variable"
	value: ExpressionNode
	bindings: Array<PatternBinding>
	// The Type the bindings read their members off: the annotation where one
	// is written, else the value's.
	subjectType: Type
	position: Position
	patternPosition: Position
	declaredType: Type | null
	type: Type
}

// One name a Pattern binds. Each step is typed as the member it reads, and
// the last step's Type is the binding's. `declaredType` is the last step's
// annotation; one on an earlier step the enricher checked itself.
export interface PatternBinding {
	name: IdentifierNode
	steps: Array<IdentifierNode>
	declaredType: Type | null
	type: Type
}

export interface VariableAssignmentStatementNode {
	nodeType: "VariableAssignmentStatement"
	name: IdentifierNode
	value: ExpressionNode
	// Where the Variable was declared, for the validator, which has no Scope.
	// Null for a builtin or an undeclared name.
	declarationPosition: Position | null
	// Set where the name can be no Variable at all, as a Function or a
	// Namespace, which the enricher reported. The validator then judges no
	// value against it. A written Constant's value is still judged.
	refused?: true
	position: Position
}

export interface NamespaceProperty {
	name: IdentifierNode
	type: Type
	value: ExpressionNode
	documentation: Documentation | null
}

// `name` keeps the Position the `Methods` key lacks.
export interface SimpleMethod {
	nodeType: "SimpleMethod"
	name: IdentifierNode
	method: FunctionValueNode
}

export interface StaticMethod {
	nodeType: "StaticMethod"
	name: IdentifierNode
	method: FunctionValueNode
}

// `overloadIndices` gives each entry of `methods` its index in the Method
// Type's `overloads`, which also holds native Overloads that have no body.
// INVARIANT: the `__overload$N` suffix comes from that index, which call
// sites resolve against, never from a position in `methods`.
export interface OverloadedMethod {
	nodeType: "OverloadedMethod"
	name: IdentifierNode
	methods: Array<FunctionValueNode>
	overloadIndices: Array<number>
}

export interface OverloadedStaticMethod {
	nodeType: "OverloadedStaticMethod"
	name: IdentifierNode
	methods: Array<FunctionValueNode>
	overloadIndices: Array<number>
}

export type Methods = Record<
	string,
	SimpleMethod | StaticMethod | OverloadedMethod | OverloadedStaticMethod
>

export interface NamespaceDefinitionStatementNode {
	nodeType: "NamespaceDefinitionStatement"
	name: IdentifierNode
	targetType: Type | null
	// The Type Parameters with Positions, which `type.generics` lacks.
	generics: Array<GenericDeclarationNode>
	conformsTo: Array<{
		name: string
		position: Position
		conditions: Array<{
			generic: string
			genericPosition: Position
			protocol: string
			protocolPosition: Position
		}>
	}>
	properties: Record<string, NamespaceProperty>
	methods: Methods
	// The native Methods of this Namespace that declare a default.
	nativeShims: Array<NativeShimNode>
	position: Position
	headPosition: Position
	type: NamespaceType
	documentation: Documentation | null
}

// The frame a native Method's default is evaluated in, which a call that
// leaves the Argument out goes through. See "A native that declares a default"
// in packages/standard-library/DEVELOPMENT.md.
export interface NativeShimNode {
	nodeType: "NativeShim"
	memberName: string
	// The entry's index in an `overload` block, or null.
	overloadIndex: number | null
	isStatic: boolean
	parameters: Array<ParameterNode>
	// The bounded Type Parameters, in declaration order, whose witnesses the
	// shim takes after the written Arguments and hands on.
	conformances: Array<string>
}

export interface ProtocolDeclarationStatementNode {
	nodeType: "ProtocolDeclarationStatement"
	name: IdentifierNode
	protocolType: ProtocolType
	// The Protocols this one extends, as written, with Positions.
	conformsTo: Array<{ name: string; position: Position }>
	// The provided Methods' bodies. `@` is `Self` bounded by this Protocol, so
	// a body calls only what the Protocol holds, through its witness.
	methods: Methods
	position: Position
	headPosition: Position
	documentation: Documentation | null
}

export interface TypeAliasStatementNode {
	nodeType: "TypeAliasStatement"
	name: IdentifierNode
	generics: Array<GenericDeclarationNode>
	type: Type
	// A refinement's predicate, typed with `@` as the base, for the language
	// server. The Type keeps only its conjuncts. Null for an ordinary Alias and
	// for a refused clause.
	predicate: ExpressionNode | null
	position: Position
	documentation: Documentation | null
}

// `type` is what the Choice's name means in Type position. It is the named
// Union of its Cases, or for a generic Choice a Generic Alias over that Union.
export interface ChoiceDeclarationStatementNode {
	nodeType: "ChoiceDeclarationStatement"
	name: IdentifierNode
	generics: Array<GenericDeclarationNode>
	// `defaultValue` is the enriched `= { … }` of a Case's payload shape.
	cases: Array<{
		name: IdentifierNode
		type: CaseType
		defaultValue: ExpressionNode | null
	}>
	type: UnionType | GenericAliasType
	position: Position
	headPosition: Position
	documentation: Documentation | null
}

// `narrows` and `narrowsFalse` say whether the condition narrows a binding
// where it holds and where it fails. See "Narrowing records" in
// DEVELOPMENT.md.
export interface IfElseStatementNode {
	nodeType: "IfElseStatement"
	condition: ExpressionNode
	narrows: boolean
	narrowsFalse: boolean
	trueBody: Array<ImplementationNode>
	falseBody: Array<ImplementationNode>
	position: Position
}

export interface IfStatementNode {
	nodeType: "IfStatement"
	condition: ExpressionNode
	narrows: boolean
	body: Array<ImplementationNode>
	position: Position
}

export interface ReturnStatementNode {
	nodeType: "ReturnStatement"
	expression: ExpressionNode
	position: Position
}

export interface FunctionStatementNode {
	nodeType: "FunctionStatement"
	name: IdentifierNode
	value: FunctionDefinitionNode
	position: Position
	headPosition: Position
	type: Type
}

// #endregion

// #region Helpers

// A null `internalName` is the `_: Type` form, which the simplifier gives a
// placeholder name.
export interface ParameterNode {
	nodeType: "Parameter"
	externalName: IdentifierNode | null
	internalName: IdentifierNode | null
	position: Position
	// The Parameter's Type, which `_: Options` has without a name. The
	// simplifier rebuilds a Record-defaulted Parameter from it.
	type: Type
	// Set only where no `: Type` was written and the expected signature gave
	// one, for an Inlay Hint.
	inferredType: Type | null
	// The enriched default, which the simplifier lowers into a JavaScript
	// default parameter.
	defaultValue: ExpressionNode | null
	// Each name a Pattern binds and where the Pattern was written, set where
	// one stands in place of the internal name. That name is then null. The
	// Simplifier names the Parameter after that Position and writes the
	// bindings out at the head of the body. Flat, so a visit's field and key
	// reach every binding.
	bindings?: Array<PatternBinding>
	patternPosition?: Position
	// Set where `lazy` was written before the Type. The Simplifier turns the
	// Parameter into a Function the body calls.
	lazy?: true
}

export interface GenericDeclarationNode {
	nodeType: "GenericDeclaration"
	name: string
	defaultType: Type | null
	inferred: boolean
	// The bound as written, or its identity on a Namespace Generic that
	// carries a woven bound and on a provided Method's `Self`.
	constraint: string | null
	// How the file names a woven bound's Protocol, for a Help that
	// writes the bound.
	spelling?: string
	position: Position
}

export interface FunctionDefinitionNode {
	nodeType: "FunctionDefinition"
	generics: Array<GenericDeclarationNode>
	parameters: Array<ParameterNode>
	body: Array<ImplementationNode>
	returnType: Type
	// Set only where no `-> Type` was written, as a Parameter's
	// `inferredType` is.
	inferredReturnType: Type | null
	// The return Type an expected signature declared for an omitted one, its
	// Type Parameters left open. A `<-` names only the members it declares.
	returnShape?: Type
	// Where an omitted `-> Type` would have gone, for the Inlay Hint.
	parameterListPosition: Position
	// The signature from its `<` or `(` to the end of the return annotation,
	// which Hover anchors to.
	headPosition: Position
	// Set where the body writes a `complete` of its own. The enricher reports
	// `complete-outside-future` unless the declared return Type is a `Future`.
	// The rewriter emits a Function returning `$future.of(async ($ctx) => …)`.
	completing?: true
}

export interface ArgumentNode {
	nodeType: "Argument"
	name: string | null
	value: ExpressionNode
	type: Type
}
// #endregion
