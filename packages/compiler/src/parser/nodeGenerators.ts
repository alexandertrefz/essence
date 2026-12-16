import type { common, parser } from "@essence-lang/interfaces"

// #region Program & Sections

export function program(
	implementation: parser.ImplementationSectionNode,
	position: common.Position,
	kind: parser.Program["kind"] = "implementation",
	imports: parser.ImportSectionNode | null = null,
	exports: parser.ExportSectionNode | null = null,
	tests: parser.TestsSectionNode | null = null,
	recovery?: parser.Recovery,
): parser.Program {
	return {
		nodeType: "Program",
		kind,
		imports,
		implementation,
		tests,
		exports,
		// Absent where the Parser abandoned nothing. See `parser.Program.recovery`.
		...(recovery === undefined ? {} : { recovery }),
		position,
	}
}

export function implementationSection(
	nodes: Array<parser.ImplementationNode> | null,
	position: common.Position,
): parser.ImplementationSectionNode {
	return {
		nodeType: "ImplementationSection",
		nodes: nodes ?? [],
		position,
	}
}

export function testsSection(
	nodes: Array<parser.TestsNode>,
	position: common.Position,
): parser.TestsSectionNode {
	return {
		nodeType: "TestsSection",
		nodes,
		position,
	}
}

// What stands between a test's name and its body, in written order.
export type TestClauses = Pick<
	parser.TestNode,
	"modifiers" | "host" | "table" | "properties"
>

export function test(
	form: parser.TestNode["form"],
	name: parser.TestNode["name"],
	clauses: TestClauses,
	body: Array<parser.ImplementationNode>,
	keywordPosition: common.Position,
	position: common.Position,
): parser.TestNode {
	return {
		nodeType: "Test",
		form,
		name,
		...clauses,
		body,
		keywordPosition,
		position,
	}
}

export function testTable(
	value: parser.ExpressionNode,
	parameters: Array<parser.ParameterNode>,
	parameterListPosition: common.Position,
	keywordPosition: common.Position,
	position: common.Position,
): parser.TestTableNode {
	return {
		nodeType: "TestTable",
		value,
		parameters,
		parameterListPosition,
		keywordPosition,
		position,
	}
}

export function testProperties(
	parameters: Array<parser.ParameterNode>,
	parameterListPosition: common.Position,
	keywordPosition: common.Position,
	position: common.Position,
): parser.TestPropertiesNode {
	return {
		nodeType: "TestProperties",
		parameters,
		parameterListPosition,
		keywordPosition,
		position,
	}
}

export function suite(
	name: parser.SuiteNode["name"],
	clauses: Pick<parser.SuiteNode, "modifiers" | "host">,
	nodes: Array<parser.TestsNode>,
	keywordPosition: common.Position,
	position: common.Position,
): parser.SuiteNode {
	return {
		nodeType: "Suite",
		name,
		...clauses,
		nodes,
		keywordPosition,
		position,
	}
}

export function testHost(
	bindings: Array<parser.TestHostBindingNode>,
	keywordPosition: common.Position,
	position: common.Position,
): parser.TestHostNode {
	return { nodeType: "TestHost", bindings, keywordPosition, position }
}

export function testHostBinding(
	name: parser.IdentifierNode,
	value: parser.ExpressionNode,
	position: common.Position,
): parser.TestHostBindingNode {
	return { nodeType: "TestHostBinding", name, value, position }
}

export function testModifier(
	name: parser.IdentifierNode,
	modifierArguments: Array<parser.TestModifierArgumentNode>,
	position: common.Position,
): parser.TestModifierNode {
	return {
		nodeType: "TestModifier",
		name,
		arguments: modifierArguments,
		position,
	}
}

export function importSection(
	groups: Array<parser.ImportGroupNode>,
	host: Array<parser.HostGroupNode>,
	position: common.Position,
	javascript: Array<parser.JavaScriptGroupNode> = [],
): parser.ImportSectionNode {
	return {
		nodeType: "ImportSection",
		groups,
		entries: groups.flatMap((group) => group.entries),
		host,
		javascript,
		position,
	}
}

export function javascriptGroup(
	source: parser.ModuleSpecifierNode,
	entries: Array<parser.JavaScriptImportNode>,
	position: common.Position,
): parser.JavaScriptGroupNode {
	return { nodeType: "JavaScriptGroup", source, entries, position }
}

export function javascriptImport(
	name: parser.IdentifierNode,
	parameters: Array<parser.ParameterNode>,
	returnType: parser.TypeDeclarationNode,
	documentation: common.Documentation | null,
): parser.JavaScriptImportNode {
	return {
		nodeType: "JavaScriptImport",
		name,
		parameters,
		returnType,
		documentation,
		position: { start: name.position.start, end: returnType.position.end },
	}
}

export function hostGroup(
	entries: Array<parser.HostImportNode>,
	position: common.Position,
): parser.HostGroupNode {
	return { nodeType: "HostGroup", entries, position }
}

export function hostImport(
	name: parser.IdentifierNode,
	type: parser.TypeDeclarationNode | null = null,
): parser.HostImportNode {
	return {
		nodeType: "HostImport",
		name,
		type,
		position:
			type === null
				? name.position
				: { start: name.position.start, end: type.position.end },
	}
}

export function importGroup(
	source: parser.ModuleSpecifierNode,
	entries: Array<parser.ImportNode>,
	position: common.Position,
): parser.ImportGroupNode {
	return {
		nodeType: "ImportGroup",
		source,
		entries,
		position,
	}
}

export function importEntry(
	name: parser.IdentifierNode,
	alias: parser.IdentifierNode | null,
	source: parser.ModuleSpecifierNode,
	position: common.Position,
): parser.ImportNode {
	return {
		nodeType: "Import",
		name,
		alias,
		source,
		position,
	}
}

// `members` is the block as written, bare entries and groups in one order,
// so `entries` keeps written order across both kinds.
export function exportSection(
	members: Array<parser.ExportNode | parser.ExportGroupNode>,
	position: common.Position,
): parser.ExportSectionNode {
	return {
		nodeType: "ExportSection",
		groups: members.flatMap((member) =>
			member.nodeType === "ExportGroup" ? [member] : [],
		),
		entries: members.flatMap((member) =>
			member.nodeType === "ExportGroup" ? member.entries : [member],
		),
		position,
	}
}

export function exportGroup(
	source: parser.ModuleSpecifierNode,
	entries: Array<parser.ExportNode>,
	position: common.Position,
): parser.ExportGroupNode {
	return {
		nodeType: "ExportGroup",
		source,
		entries,
		position,
	}
}

export function exportEntry(
	name: parser.IdentifierNode,
	alias: parser.IdentifierNode | null,
	source: parser.ModuleSpecifierNode | null,
	position: common.Position,
	opaque = false,
): parser.ExportNode {
	return {
		nodeType: "Export",
		name,
		alias,
		source,
		position,
		...(opaque ? { opaque: true as const } : {}),
	}
}

export function moduleSpecifier(
	path: string,
	position: common.Position,
): parser.ModuleSpecifierNode {
	return {
		nodeType: "ModuleSpecifier",
		path,
		position,
	}
}

// #endregion

// #region Expressions

export function methodInvocation(
	base: parser.ExpressionNode,
	member: parser.IdentifierNode,
	namespaceSpecifier: parser.IdentifierNode | null,
	args: Array<parser.ArgumentNode>,
	position: common.Position,
): parser.MethodInvocationNode {
	return {
		nodeType: "MethodInvocation",
		base,
		member,
		namespaceSpecifier,
		arguments: args,
		position,
	}
}

export function functionInvocation(
	name: parser.ExpressionNode,
	args: Array<parser.ArgumentNode>,
	position: common.Position,
	typeArguments: Array<parser.TypeDeclarationNode> = [],
): parser.FunctionInvocationNode {
	return {
		nodeType: "FunctionInvocation",
		name,
		arguments: args,
		position,
		...(typeArguments.length === 0 ? {} : { typeArguments }),
	}
}

export function recordValueNode(
	type: parser.TypeDeclarationNode | null,
	members: Record<string, parser.RecordValueMemberNode>,
	position: common.Position,
): parser.RecordValueNode {
	return {
		nodeType: "RecordValue",
		type,
		members,
		position,
	}
}

export function stringValueNode(
	value: string,
	position: common.Position,
): parser.StringValueNode {
	return {
		nodeType: "StringValue",
		value,
		position,
	}
}

export function interpolatedStringValueNode(
	segments: Array<parser.InterpolationSegmentNode>,
	position: common.Position,
): parser.InterpolatedStringValueNode {
	return {
		nodeType: "InterpolatedStringValue",
		segments,
		position,
	}
}

export function integerValueNode(
	value: string,
	position: common.Position,
): parser.IntegerValueNode {
	return {
		nodeType: "IntegerValue",
		value,
		position,
	}
}

export function rationalValueNode(
	numerator: string,
	denominator: string,
	position: common.Position,
): parser.RationalValueNode {
	return {
		nodeType: "RationalValue",
		numerator,
		denominator,
		position,
	}
}

export function booleanValueNode(
	value: boolean,
	position: common.Position,
): parser.BooleanValueNode {
	return {
		nodeType: "BooleanValue",
		value,
		position,
	}
}

export function functionValueNode(
	value: parser.FunctionDefinitionNode,
	position: common.Position,
): parser.FunctionValueNode {
	return {
		nodeType: "FunctionValue",
		value,
		position,
	}
}

export function listValueNode(
	values: Array<parser.ExpressionNode>,
	position: common.Position,
): parser.ListValueNode {
	return {
		nodeType: "ListValue",
		values,
		position,
	}
}

export function dictionaryValueNode(
	entries: Array<parser.DictionaryEntryNode>,
	position: common.Position,
): parser.DictionaryValueNode {
	return {
		nodeType: "DictionaryValue",
		entries,
		position,
	}
}

export function lookup(
	base: parser.ExpressionNode,
	member: parser.IdentifierNode,
	position: common.Position,
): parser.LookupNode {
	return { nodeType: "Lookup", base, member, position }
}

export function memberPath(
	steps: Array<parser.IdentifierNode>,
	position: common.Position,
): parser.MemberPathNode {
	return { nodeType: "MemberPath", steps, position }
}

export function self(position: common.Position): parser.SelfNode {
	return {
		nodeType: "Self",
		position,
	}
}

export function refusedValue(
	base: parser.ExpressionNode,
	position: common.Position,
): parser.RefusedValueNode {
	return {
		nodeType: "RefusedValue",
		base,
		position,
	}
}

export function identifier(
	content: string,
	position: common.Position,
): parser.IdentifierNode {
	return {
		nodeType: "Identifier",
		content,
		position,
	}
}

export function caseValueNode(
	choice: parser.IdentifierNode | null,
	typeArguments: Array<parser.TypeDeclarationNode> | null,
	caseName: parser.IdentifierNode,
	value: parser.ExpressionNode | null,
	position: common.Position,
): parser.CaseValueNode {
	return {
		nodeType: "CaseValue",
		choice,
		typeArguments,
		caseName,
		value,
		position,
	}
}

// `brackets` and `bare` are set only where they hold, so a braced update
// merging a whole value carries neither. See `parser.CombinationNode.brackets`.
export function combination(
	lhs: parser.ExpressionNode,
	rhs: parser.ExpressionNode,
	position: common.Position,
	form: { brackets?: boolean; bare?: boolean } = {},
): parser.CombinationNode {
	return {
		nodeType: "Combination",
		lhs,
		rhs,
		...(form.brackets === true ? { brackets: true as const } : {}),
		...(form.bare === true ? { bare: true as const } : {}),
		position,
	}
}

export function match(
	value: parser.ExpressionNode,
	returnType: parser.TypeDeclarationNode | null,
	handlers: Array<{
		matcher: parser.MatcherNode
		guard: parser.ExpressionNode | null
		body: Array<parser.ImplementationNode>
	}>,
	position: common.Position,
): parser.MatchNode {
	return {
		nodeType: "Match",
		value,
		returnType,
		handlers,
		position,
	}
}

export function define(
	returnType: parser.TypeDeclarationNode | null,
	arms: Array<parser.DefineArmNode>,
	otherwise: parser.DefineOtherwiseNode,
	position: common.Position,
): parser.DefineNode {
	return {
		nodeType: "Define",
		returnType,
		arms,
		otherwise,
		position,
	}
}

export function start(
	expression: parser.ExpressionNode,
	position: common.Position,
): parser.StartNode {
	return {
		nodeType: "Start",
		expression,
		position,
	}
}

export function complete(
	expression: parser.ExpressionNode,
	position: common.Position,
): parser.CompleteNode {
	return {
		nodeType: "Complete",
		expression,
		position,
	}
}

export function wildcardMatcher(
	position: common.Position,
): parser.WildcardMatcherNode {
	return {
		nodeType: "WildcardMatcher",
		position,
	}
}

export function literalMatcher(
	value: parser.LiteralMatcherValueNode,
	position: common.Position,
): parser.LiteralMatcherNode {
	return {
		nodeType: "LiteralMatcher",
		value,
		position,
	}
}

export function caseMatcher(
	choice: parser.IdentifierNode | null,
	caseName: parser.IdentifierNode,
	binding: parser.CaseBinderNode | null,
	position: common.Position,
): parser.CaseMatcherNode {
	return {
		nodeType: "CaseMatcher",
		choice,
		caseName,
		binding,
		position,
	}
}

export function orMatcher(
	alternatives: parser.OrMatcherNode["alternatives"],
	position: common.Position,
): parser.OrMatcherNode {
	return { nodeType: "OrMatcher", alternatives, position }
}

export function orPattern(
	alternatives: parser.OrPatternNode["alternatives"],
	position: common.Position,
): parser.OrPatternNode {
	return { nodeType: "OrPattern", alternatives, position }
}

export function listPattern(
	items: parser.ListPatternNode["items"],
	position: common.Position,
): parser.ListPatternNode {
	return { nodeType: "ListPattern", items, position }
}

export function listRest(
	name: parser.IdentifierNode | null,
	position: common.Position,
): parser.ListRestNode {
	return { nodeType: "ListRest", name, position }
}

export function pattern(
	members: Record<string, parser.PatternMemberNode>,
	binder: parser.IdentifierNode | null,
	position: common.Position,
): parser.PatternNode {
	return {
		nodeType: "Pattern",
		members,
		binder,
		position,
	}
}

export function patternTypeMember(
	name: parser.IdentifierNode,
	type: parser.TypeDeclarationNode | null,
	binder: parser.PatternBinderNode | null,
	position: common.Position,
): parser.PatternMemberNode {
	return { kind: "Type", name, type, binder, position }
}

export function patternValueMember(
	name: parser.IdentifierNode,
	value: parser.ValuePatternNode,
	position: common.Position,
): parser.PatternMemberNode {
	return { kind: "Value", name, value, position }
}

// #endregion

// #region Statements

export function constantDeclarationStatement(
	name: parser.IdentifierNode | parser.PatternNode | parser.ListPatternNode,
	type: parser.TypeDeclarationNode | null,
	value: parser.ExpressionNode,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.ConstantDeclarationStatementNode {
	return {
		nodeType: "ConstantDeclarationStatement",
		type,
		name,
		value,
		position,
		documentation,
	}
}

export function variableDeclarationStatement(
	name: parser.IdentifierNode | parser.PatternNode | parser.ListPatternNode,
	type: parser.TypeDeclarationNode | null,
	value: parser.ExpressionNode,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.VariableDeclarationStatementNode {
	return {
		nodeType: "VariableDeclarationStatement",
		type,
		name,
		value,
		position,
		documentation,
	}
}

export function variableAssignmentStatement(
	name: parser.IdentifierNode,
	value: parser.ExpressionNode,
	position: common.Position,
): parser.VariableAssignmentStatementNode {
	return { nodeType: "VariableAssignmentStatement", name, value, position }
}

export function conformanceClause(
	protocol: parser.IdentifierNode,
	typeArguments: Array<parser.TypeDeclarationNode>,
	conditions: Array<parser.WhereConditionNode>,
	position: common.Position,
): parser.ConformanceClauseNode {
	return {
		nodeType: "ConformanceClause",
		protocol,
		arguments: typeArguments,
		conditions,
		position,
	}
}

export function bound(
	protocol: parser.IdentifierNode,
	typeArguments: Array<parser.TypeDeclarationNode>,
	fixes: Array<parser.AssociatedTypeDefinitionNode>,
	position: common.Position,
): parser.BoundNode {
	return {
		nodeType: "Bound",
		protocol,
		arguments: typeArguments,
		fixes,
		position,
	}
}

export function whereCondition(
	generic: parser.IdentifierNode,
	bound: parser.BoundNode,
	position: common.Position,
): parser.WhereConditionNode {
	return { nodeType: "WhereCondition", generic, bound, position }
}

export function namespaceDefinitionStatement(
	name: parser.IdentifierNode,
	generics: Array<parser.GenericDeclarationNode>,
	targetType: parser.TypeDeclarationNode | null,
	conformsTo: Array<parser.ConformanceClauseNode>,
	body: Array<
		| NamespaceProperty
		| NamespaceMethod
		| parser.AssociatedTypeDefinitionNode
	>,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.NamespaceDefinitionStatementNode {
	const associatedTypes = body.filter(
		(node): node is parser.AssociatedTypeDefinitionNode =>
			node.nodeType === "AssociatedTypeDefinition",
	)
	const properties = body.reduce<NamespaceProperties>((prev, curr) => {
		if (curr.nodeType === "NamespacePropertyNode") {
			prev[curr.name.content] = {
				name: curr.name,
				documentation: curr.documentation,
				type: curr.type,
				value: curr.value,
			}
		}

		return prev
	}, {})

	const methods = body.reduce<parser.NamespaceMethods>((prev, curr) => {
		if (
			curr.nodeType !== "NamespacePropertyNode" &&
			curr.nodeType !== "AssociatedTypeDefinition"
		) {
			if (curr.nodeType === "SimpleMethodNode") {
				prev[curr.name.content] = {
					nodeType: "SimpleMethod",
					name: curr.name,
					method: curr.method,
				}
			} else if (curr.nodeType === "StaticMethodNode") {
				prev[curr.name.content] = {
					nodeType: "StaticMethod",
					name: curr.name,
					method: curr.method,
				}
			} else if (curr.nodeType === "OverloadedMethodNode") {
				prev[curr.name.content] = {
					nodeType: "OverloadedMethod",
					name: curr.name,
					methods: curr.methods,
					position: curr.position,
					documentation: curr.documentation,
				}
			} else if (curr.nodeType === "OverloadedStaticMethodNode") {
				prev[curr.name.content] = {
					nodeType: "OverloadedStaticMethod",
					name: curr.name,
					methods: curr.methods,
					position: curr.position,
					documentation: curr.documentation,
				}
			} else if (curr.nodeType === "SimpleMethodSignatureNode") {
				prev[curr.name.content] = {
					nodeType: "SimpleMethodSignature",
					name: curr.name,
					signature: curr.signature,
				}
			} else if (curr.nodeType === "StaticMethodSignatureNode") {
				prev[curr.name.content] = {
					nodeType: "StaticMethodSignature",
					name: curr.name,
					signature: curr.signature,
				}
			} else if (curr.nodeType === "OverloadedMethodSignaturesNode") {
				prev[curr.name.content] = {
					nodeType: "OverloadedMethodSignatures",
					name: curr.name,
					methods: curr.methods,
					position: curr.position,
					documentation: curr.documentation,
				}
			} else if (
				curr.nodeType === "OverloadedStaticMethodSignaturesNode"
			) {
				prev[curr.name.content] = {
					nodeType: "OverloadedStaticMethodSignatures",
					name: curr.name,
					methods: curr.methods,
					position: curr.position,
					documentation: curr.documentation,
				}
			}
		}

		return prev
	}, {})

	return {
		nodeType: "NamespaceDefinitionStatement",
		targetType,
		conformsTo,
		associatedTypes,
		name,
		generics,
		position,
		documentation,
		properties,
		methods,
	}
}

export function protocolDeclarationStatement(
	name: parser.IdentifierNode,
	generics: Array<parser.GenericDeclarationNode>,
	conformsTo: Array<parser.ConformanceClauseNode>,
	body: Array<
		parser.ProtocolMethods[string] | parser.AssociatedTypeDeclarationNode
	>,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.ProtocolDeclarationStatementNode {
	const associatedTypes: Array<parser.AssociatedTypeDeclarationNode> = []
	const methods: parser.ProtocolMethods = {}

	for (let node of body) {
		if (node.nodeType === "AssociatedTypeDeclaration") {
			associatedTypes.push(node)
		} else {
			methods[node.name.content] = node
		}
	}

	return {
		nodeType: "ProtocolDeclarationStatement",
		name,
		generics,
		conformsTo,
		associatedTypes,
		methods,
		position,
		documentation,
	}
}

export function protocolMethodSignature(
	parameters: Array<parser.ParameterNode>,
	returnType: parser.TypeDeclarationNode,
	body: parser.FunctionValueNode | null,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.ProtocolMethodSignatureNode {
	return {
		nodeType: "ProtocolMethodSignature",
		parameters,
		returnType,
		body,
		position,
		documentation,
	}
}

export function nativeMethodSignature(
	generics: Array<parser.GenericDeclarationNode>,
	parameters: Array<parser.ParameterNode>,
	returnType: parser.TypeDeclarationNode,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.NativeMethodSignatureNode {
	return {
		nodeType: "NativeMethodSignature",
		generics,
		parameters,
		returnType,
		position,
		documentation,
	}
}

export function ifElseStatementNode(
	ifStatement: parser.IfStatementNode,
	falseBody:
		| Array<parser.ImplementationNode>
		| parser.IfStatementNode
		| parser.IfElseStatementNode,
	position: common.Position,
): parser.IfElseStatementNode {
	if (!Array.isArray(falseBody)) {
		falseBody = [falseBody]
	}

	return {
		nodeType: "IfElseStatement",
		condition: ifStatement.condition,
		trueBody: ifStatement.body,
		falseBody,
		position,
	}
}

export function ifStatement(
	condition: parser.ExpressionNode,
	body: Array<parser.ImplementationNode>,
	position: common.Position,
): parser.IfStatementNode {
	return { nodeType: "IfStatement", condition, body, position }
}

export function expectStatement(
	value: parser.ExpressionNode,
	type: parser.TypeDeclarationNode | null,
	snapshot: parser.SnapshotNode | null,
	position: common.Position,
): parser.ExpectStatementNode {
	return { nodeType: "ExpectStatement", value, type, snapshot, position }
}

export function requireStatement(
	value: parser.ExpressionNode,
	type: parser.TypeDeclarationNode | null,
	snapshot: parser.SnapshotNode | null,
	position: common.Position,
): parser.RequireStatementNode {
	return { nodeType: "RequireStatement", value, type, snapshot, position }
}

export function refutableConstantStatement(
	matcher: parser.MatcherNode,
	value: parser.ExpressionNode,
	otherwise: Array<parser.ImplementationNode>,
	otherwisePosition: common.Position | null,
	insideTest: boolean,
	position: common.Position,
): parser.RefutableConstantStatementNode {
	return {
		nodeType: "RefutableConstantStatement",
		matcher,
		value,
		otherwise,
		otherwisePosition,
		insideTest,
		position,
	}
}

export function snapshot(
	name: parser.StringValueNode | null,
	value: parser.StringValueNode | null,
	valuePosition: common.Position,
	keywordPosition: common.Position,
	position: common.Position,
): parser.SnapshotNode {
	return {
		nodeType: "Snapshot",
		name,
		value,
		valuePosition,
		keywordPosition,
		position,
	}
}

export function returnStatement(
	expression: parser.ExpressionNode,
	position: common.Position,
): parser.ReturnStatementNode {
	return { nodeType: "ReturnStatement", expression, position }
}

export function functionStatement(
	name: parser.IdentifierNode,
	value: parser.FunctionDefinitionNode,
	position: common.Position,
): parser.FunctionStatementNode {
	return { nodeType: "FunctionStatement", name, value, position }
}

export function overloadedFunctionStatement(
	name: parser.IdentifierNode,
	methods: Array<parser.FunctionValueNode | parser.NativeMethodSignatureNode>,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.OverloadedFunctionStatementNode {
	return {
		nodeType: "OverloadedFunctionStatement",
		name,
		methods,
		position,
		documentation,
	}
}

export function choiceDeclarationStatement(
	name: parser.IdentifierNode,
	generics: Array<parser.GenericDeclarationNode>,
	cases: Array<parser.ChoiceCaseNode>,
	position: common.Position,
	documentation: common.Documentation | null = null,
): parser.ChoiceDeclarationStatementNode {
	return {
		nodeType: "ChoiceDeclarationStatement",
		name,
		generics,
		cases,
		position,
		documentation,
	}
}

export function typeAliasStatement(
	name: parser.IdentifierNode,
	generics: Array<parser.GenericDeclarationNode>,
	type: parser.TypeDeclarationNode,
	predicate: parser.ExpressionNode | null,
	position: common.Position,
	documentation: common.Documentation | null = null,
	distinct: boolean = false,
): parser.TypeAliasStatementNode {
	return {
		nodeType: "TypeAliasStatement",
		name,
		generics,
		type,
		...(distinct ? { distinct: true as const } : {}),
		predicate,
		position,
		documentation,
	}
}

// #endregion

// #region Helpers

export function memberTypeDeclaration(
	base: parser.IdentifierNode,
	member: parser.IdentifierNode,
): parser.MemberTypeDeclarationNode {
	return {
		nodeType: "MemberTypeDeclaration",
		base,
		member,
		position: { start: base.position.start, end: member.position.end },
	}
}

// `any Printable`, from the `any` to the end of the Protocol's bound.
export function existentialTypeDeclaration(
	any: common.Position,
	protocols: Array<parser.BoundNode>,
): parser.ExistentialTypeDeclarationNode {
	return {
		nodeType: "ExistentialTypeDeclaration",
		protocols,
		position: {
			start: any.start,
			end: (protocols.at(-1) ?? { position: any }).position.end,
		},
	}
}

export function identifierTypeDeclaration(
	type: parser.IdentifierNode,
	position: common.Position,
): parser.IdentifierTypeDeclarationNode {
	return {
		nodeType: "IdentifierTypeDeclaration",
		type,
		position,
	}
}

type KeyTypePair = {
	name: parser.IdentifierNode
	type: parser.TypeDeclarationNode
	position: common.Position
}

type KeyTypePairObject = {
	data: Record<string, parser.RecordTypeMemberNode>
	position: common.Position
}

export function keyTypePair(
	name: parser.IdentifierNode,
	type: parser.TypeDeclarationNode,
	position: common.Position,
): KeyTypePair {
	return { name, type, position }
}

export function buildKeyTypePairList(
	ktpList: Array<KeyTypePair>,
	ktp: KeyTypePair,
): KeyTypePairObject {
	const keyTypePairList = [...ktpList, ktp]

	return {
		data: keyTypePairList.reduce<KeyTypePairObject["data"]>(
			(prev, curr) => {
				prev[curr.name.content] = { name: curr.name, type: curr.type }
				return prev
			},
			{},
		),
		position: {
			start: keyTypePairList[0].position.start,
			end: keyTypePairList[keyTypePairList.length - 1].position.end,
		},
	}
}

export function recordTypeDeclaration(
	members: Record<string, parser.RecordTypeMemberNode>,
	position: common.Position,
): parser.RecordTypeDeclarationNode {
	return {
		nodeType: "RecordTypeDeclaration",
		members,
		position,
	}
}

export function unionTypeDeclaration(
	types: Array<parser.TypeDeclarationNode>,
	position: common.Position,
): parser.UnionTypeDeclarationNode {
	return {
		nodeType: "UnionTypeDeclaration",
		types,
		position,
	}
}

export function functionTypeParameter(
	externalName: parser.IdentifierNode | null,
	type: parser.TypeDeclarationNode,
	position: common.Position,
): parser.FunctionTypeParameterNode {
	return {
		nodeType: "FunctionTypeParameter",
		externalName,
		type,
		position,
	}
}

export function functionTypeDeclaration(
	parameterTypes: Array<parser.FunctionTypeParameterNode>,
	returnType: parser.TypeDeclarationNode,
	position: common.Position,
): parser.FunctionTypeDeclarationNode {
	return {
		nodeType: "FunctionTypeDeclaration",
		parameterTypes,
		returnType,
		position,
	}
}

export function genericTypeDeclaration(
	baseType: parser.UngenericTypeDeclarationNode,
	generics: Array<parser.TypeDeclarationNode>,
	position: common.Position,
): parser.GenericTypeDeclarationNode {
	return {
		nodeType: "GenericTypeDeclaration",
		baseType,
		generics,
		position,
	}
}

export function genericDeclarationNode(
	name: parser.IdentifierNode,
	defaultType: parser.TypeDeclarationNode | null,
	inferred: boolean,
	bounds: Array<parser.BoundNode>,
	position: common.Position,
): parser.GenericDeclarationNode {
	return {
		nodeType: "GenericDeclarationNode",
		name,
		defaultType,
		inferred,
		bounds,
		position,
	}
}

export function genericFunctionDefinition(
	generics: Array<parser.GenericDeclarationNode>,
	parameters: Array<parser.ParameterNode>,
	returnType: parser.TypeDeclarationNode,
	body: Array<parser.ImplementationNode>,
	parameterListPosition: common.Position,
	documentation: common.Documentation | null = null,
	completing = false,
	genericListPosition: common.Position | null = null,
): parser.FunctionDefinitionNode {
	return {
		nodeType: "FunctionDefinition",
		generics,
		parameters,
		returnType,
		body,
		documentation,
		parameterListPosition,
		...(genericListPosition === null ? {} : { genericListPosition }),
		...(completing ? { completing: true as const } : {}),
	}
}

export function functionDefinition(
	parameters: Array<parser.ParameterNode>,
	returnType: parser.TypeDeclarationNode | null,
	body: Array<parser.ImplementationNode>,
	parameterListPosition: common.Position,
	documentation: common.Documentation | null = null,
	completing = false,
): parser.FunctionDefinitionNode {
	return {
		nodeType: "FunctionDefinition",
		generics: [],
		parameters,
		returnType,
		body,
		documentation,
		parameterListPosition,
		...(completing ? { completing: true as const } : {}),
	}
}

export function parameter(
	externalName: parser.IdentifierNode | null,
	internalName:
		| parser.IdentifierNode
		| parser.PatternNode
		| parser.ListPatternNode
		| null,
	type: parser.TypeDeclarationNode | null,
	position: common.Position,
	documentation: common.Documentation | null = null,
	defaultValue: parser.ExpressionNode | null = null,
): parser.ParameterNode {
	return {
		nodeType: "Parameter",
		externalName,
		internalName,
		type,
		defaultValue,
		position,
		documentation,
	}
}

type KeyValuePair = {
	name: parser.IdentifierNode
	// Null exactly where `group` is set.
	value: parser.ExpressionNode | null
	position: common.Position
	shorthand: boolean
	// A braced descend: a whole member list one level down, written in place
	// of a value.
	group: parser.RecordValueNode | null
	// Null on an ordinary key. A path key carries every step it was written
	// with, the first being the Node `name` points at. `keyOf` keys it under
	// the dotted spelling, so the Parser can refuse `server` beside `server.port`.
	steps: Array<parser.IdentifierNode> | null
}

type KeyValuePairObject = {
	data: Record<string, parser.RecordValueMemberNode>
	position: common.Position
}

export function keyValuePair(
	name: parser.IdentifierNode,
	value: parser.ExpressionNode,
	position: common.Position,
	shorthand = false,
	steps: Array<parser.IdentifierNode> | null = null,
): KeyValuePair {
	return { name, value, position, shorthand, steps, group: null }
}

export function keyGroupPair(
	name: parser.IdentifierNode,
	group: parser.RecordValueNode,
	position: common.Position,
	steps: Array<parser.IdentifierNode>,
): KeyValuePair {
	return { name, value: null, position, shorthand: false, steps, group }
}

// The dotted spelling a path key is stored under, and the plain name of
// every other key. The Parser's clash check and the stored key both use it.
export function keyOf(pair: {
	name: parser.IdentifierNode
	steps: Array<parser.IdentifierNode> | null
}): string {
	return pair.steps === null
		? pair.name.content
		: pair.steps.map((step) => step.content).join(".")
}

export function buildKeyValuePairList(
	kvpList: Array<KeyValuePair>,
	kvp: KeyValuePair,
): KeyValuePairObject {
	const keyValuePairList = [...kvpList, kvp]

	return {
		data: keyValuePairList.reduce<KeyValuePairObject["data"]>(
			(prev, curr) => {
				// `shorthand`, `steps` and `group` are set only where they
				// hold, so a plain `name = value` member carries none of them.
				let member: parser.RecordValueMemberNode = {
					name: curr.name,
					value: curr.value,
				}

				if (curr.shorthand) {
					member.shorthand = true
				}

				if (curr.steps !== null) {
					member.steps = curr.steps
				}

				if (curr.group !== null) {
					member.group = curr.group
				}

				prev[keyOf(curr)] = member
				return prev
			},
			{},
		),
		position: {
			start: keyValuePairList[0].position.start,
			end: keyValuePairList[keyValuePairList.length - 1].position.end,
		},
	}
}

export function argument(
	name: parser.IdentifierNode | null,
	value: parser.ExpressionNode,
): parser.ArgumentNode {
	return {
		nodeType: "Argument",
		name,
		value,
	}
}

type SimpleMethodNode = {
	nodeType: "SimpleMethodNode"
	name: parser.IdentifierNode
	method: parser.FunctionValueNode
}

type StaticMethodNode = {
	nodeType: "StaticMethodNode"
	name: parser.IdentifierNode
	method: parser.FunctionValueNode
}

type OverloadedMethodNode = {
	nodeType: "OverloadedMethodNode"
	name: parser.IdentifierNode
	methods: Array<parser.FunctionValueNode>
	position: common.Position
	documentation: common.Documentation | null
}

type OverloadedStaticMethodNode = {
	nodeType: "OverloadedStaticMethodNode"
	name: parser.IdentifierNode
	methods: Array<parser.FunctionValueNode>
	position: common.Position
	documentation: common.Documentation | null
}

// The `declarations { … }` counterparts: a body-less native signature in
// place of the block, and overload entries that may mix the two forms.
type SimpleMethodSignatureNode = {
	nodeType: "SimpleMethodSignatureNode"
	name: parser.IdentifierNode
	signature: parser.NativeMethodSignatureNode
}

type StaticMethodSignatureNode = {
	nodeType: "StaticMethodSignatureNode"
	name: parser.IdentifierNode
	signature: parser.NativeMethodSignatureNode
}

type OverloadedMethodSignaturesNode = {
	nodeType: "OverloadedMethodSignaturesNode"
	name: parser.IdentifierNode
	methods: Array<parser.FunctionValueNode | parser.NativeMethodSignatureNode>
	position: common.Position
	documentation: common.Documentation | null
}

type OverloadedStaticMethodSignaturesNode = {
	nodeType: "OverloadedStaticMethodSignaturesNode"
	name: parser.IdentifierNode
	methods: Array<parser.FunctionValueNode | parser.NativeMethodSignatureNode>
	position: common.Position
	documentation: common.Documentation | null
}

type NamespaceProperty = {
	nodeType: "NamespacePropertyNode"
	name: parser.IdentifierNode
	documentation: common.Documentation | null
	type: parser.TypeDeclarationNode | null
	value: parser.ExpressionNode | null
}

type NamespaceProperties = Record<string, parser.NamespacePropertyNode>

type NamespaceMethod =
	| SimpleMethodNode
	| StaticMethodNode
	| OverloadedMethodNode
	| OverloadedStaticMethodNode
	| SimpleMethodSignatureNode
	| StaticMethodSignatureNode
	| OverloadedMethodSignaturesNode
	| OverloadedStaticMethodSignaturesNode

// #endregion
