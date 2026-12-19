/*
 * The reader's side of the standard library reference: the pages, their order,
 * and the reader groups on each, such as `Searching`. `libraryPages.ts` decides
 * by rule which page a declaration goes on.
 *
 * Every member is keyed `Namespace::member`, exactly once. A member missing
 * here or a key the sources lack stops the generator, so the table never drifts
 * from the library. `description` and `taughtOn` only seed a new page, and
 * `--sync` keeps them.
 */

export interface GroupDefinition {
	/** The `##` heading. Kept identical across pages for the same idea. */
	label: string
	/** Declared members, `Namespace::member`, in the order the group shows them. */
	members: string[]
	/** Provided and derived member names the group also shows. */
	provided?: string[]
}

export interface PageDefinition {
	/** As in `/docs/library/<slug>`. */
	slug: string
	title: string
	/** The sidebar's order; the hand-written overview is 10. */
	order: number
	/**
	 * The run the page sits under in the sidebar, by what its Type is for, in
	 * title case. The pages of a run stand next to each other in `order`.
	 */
	sidebarGroup: string
	/** Seeds the page's frontmatter `description` when the generator creates it. */
	description: string
	/** Seeds the page's "Taught on" line: the Language pages that teach the type. */
	taughtOn: string[]
	groups: GroupDefinition[]
	/** The pages or anchors the page ends by pointing to, as `library/list#group`. */
	seeAlso?: string[]
	/** One hand-written paragraph under the lede, for a fact no declaration states. */
	note?: string
	/**
	 * What the page calls its section of Type Aliases. "The tower" is the
	 * numeric one's and says nothing anywhere else, so a page with aliases of
	 * its own names them.
	 */
	towerLabel?: string
}

export const PAGES: PageDefinition[] = [
	{
		slug: "integer",
		title: "Integer",
		order: 20,
		sidebarGroup: "Numbers",
		description:
			"Whole numbers of any size that never overflow: arithmetic, parsing, testing and printing.",
		taughtOn: [
			"language/method-calls",
			"language/numbers",
			"language/checked-refinements",
		],
		groups: [
			{
				label: "Creating",
				members: ["Integer::parse"],
			},
			{
				label: "Equality, ordering and printing",
				members: [
					"Integer::is",
					"Integer::isNot",
					"Integer::compare",
					"Integer::toString",
				],
			},
			{
				label: "Arithmetic",
				members: [
					"Integer::add",
					"NonNegativeInteger::add",
					"PositiveInteger::add",
					"Integer::subtract",
					"Integer::multiply",
					"NonZeroInteger::multiply",
					"NonNegativeInteger::multiply",
					"PositiveInteger::multiply",
					"Integer::divide",
					"NonZeroInteger::divide",
					"Integer::remainder",
					"Integer::quotient",
					"Integer::raise",
					"NonZeroInteger::raise",
					"PositiveInteger::raise",
					"Integer::squareRoot",
					"NonNegativeInteger::squareRoot",
					"PositiveInteger::squareRoot",
				],
			},
			{
				label: "Comparing",
				members: [
					"Integer::isLessThan",
					"Integer::isLessThanOrEqualTo",
					"Integer::isGreaterThan",
					"Integer::isGreaterThanOrEqualTo",
				],
				provided: ["isBetween", "clamp"],
			},
			{
				label: "Testing",
				members: [
					"Integer::isEven",
					"Integer::isOdd",
					"Integer::isPositive",
					"Integer::isNegative",
					"Integer::isZero",
					"Integer::isWholeNumber",
					"Integer::isMultiple",
					"Integer::isPrime",
				],
			},
			{
				label: "Sign and rounding",
				members: [
					"Integer::absolute",
					"NonZeroInteger::absolute",
					"Integer::negate",
					"NonZeroInteger::negate",
					"Integer::round",
					"Integer::approximate",
				],
			},
			{
				label: "Number theory",
				members: [
					"Integer::greatestCommonDivisor",
					"Integer::leastCommonMultiple",
					"Integer::factorial",
					"NonNegativeInteger::factorial",
				],
			},
			{
				label: "Converting",
				members: ["Integer::toRational"],
			},
		],
	},
	{
		slug: "rational",
		title: "Rational",
		order: 30,
		sidebarGroup: "Numbers",
		description:
			"Exact fractions in lowest terms: arithmetic, rounding, and the forms a Rational prints in.",
		taughtOn: ["language/method-calls", "language/numbers"],
		groups: [
			{
				label: "Creating",
				members: ["Rational::of", "Rational::parse"],
			},
			{
				label: "Equality, ordering and printing",
				members: [
					"Rational::is",
					"Rational::isNot",
					"Rational::compare",
					"Rational::toString",
				],
			},
			{
				label: "Arithmetic",
				members: [
					"Rational::add",
					"NonNegativeRational::add",
					"PositiveRational::add",
					"Rational::subtract",
					"Rational::multiply",
					"NonZeroRational::multiply",
					"NonNegativeRational::multiply",
					"PositiveRational::multiply",
					"Rational::divide",
					"Rational::remainder",
					"Rational::quotient",
					"Rational::raise",
					"Rational::squareRoot",
					"NonNegativeRational::squareRoot",
				],
			},
			{
				label: "Comparing",
				members: [
					"Rational::isLessThan",
					"Rational::isLessThanOrEqualTo",
					"Rational::isGreaterThan",
					"Rational::isGreaterThanOrEqualTo",
				],
				provided: ["isBetween", "clamp"],
			},
			{
				label: "Testing",
				members: [
					"Rational::isWholeNumber",
					"Rational::isPositive",
					"Rational::isNegative",
					"Rational::isZero",
				],
			},
			{
				label: "Parts",
				members: [
					"Rational::numerator",
					"NonZeroRational::numerator",
					"Rational::denominator",
					"Rational::absolute",
					"NonZeroRational::absolute",
				],
			},
			{
				label: "Sign and rounding",
				members: [
					"Rational::negate",
					"NonZeroRational::negate",
					"Rational::reciprocal",
					"NonZeroRational::reciprocal",
					"Rational::round",
					"Rational::approximate",
				],
			},
			{
				label: "Converting",
				members: ["Rational::toRational"],
			},
		],
	},
	{
		slug: "number",
		title: "Number",
		order: 40,
		sidebarGroup: "Numbers",
		description:
			"The union of Integer and Rational: π, τ, e and φ to the places asked for, totals, parsing, and comparing across kinds.",
		taughtOn: ["language/numbers", "language/unions-and-type-aliases"],
		groups: [
			{
				label: "Constants",
				members: [
					"Number::pi",
					"Number::tau",
					"Number::e",
					"Number::goldenRatio",
				],
			},
			{
				label: "Aggregates",
				members: [
					"Number::sum",
					"Number::product",
					"Number::average",
					"Number::lowest",
					"Number::highest",
				],
			},
			{
				label: "Creating",
				members: ["Number::parse"],
			},
			{
				label: "Cross-kind equality, ordering and printing",
				members: ["Number::is", "Number::compare", "Number::toString"],
				provided: ["isNot"],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
			{
				label: "Mixed arithmetic",
				members: ["Number::add", "Number::multiply"],
			},
		],
	},
	{
		slug: "irrational",
		title: "Irrational",
		order: 50,
		sidebarGroup: "Numbers",
		description:
			"The exact side of the tower, from `essence:irrational`: exact roots and constants, and ordering across every kind of number.",
		taughtOn: ["language/numbers"],
		groups: [
			{
				label: "Constants",
				members: [
					"Irrational::Pi",
					"Irrational::Tau",
					"Irrational::E",
					"Irrational::GoldenRatio",
				],
			},
			{
				label: "Exact roots",
				members: ["Exact::exactSquareRoot"],
			},
			{
				label: "Mixed arithmetic",
				members: [
					"Exact::add",
					"Exact::subtract",
					"Exact::multiply",
					"Exact::divide",
				],
			},
			{
				label: "Cross-kind equality, ordering and printing",
				members: ["Real::is", "Real::compare", "Real::toString"],
				provided: ["isNot"],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
		],
	},
	{
		slug: "algebraic",
		title: "Algebraic",
		order: 60,
		sidebarGroup: "Numbers",
		description:
			"Exact irrational numbers such as square roots: arithmetic, comparison, rounding and printing.",
		taughtOn: ["language/numbers"],
		groups: [
			{
				label: "Equality, ordering and printing",
				members: [
					"Algebraic::is",
					"Algebraic::compare",
					"Algebraic::toString",
				],
				provided: ["isNot"],
			},
			{
				label: "Arithmetic",
				members: [
					"Algebraic::add",
					"Algebraic::subtract",
					"Algebraic::multiply",
					"Algebraic::divide",
					"Algebraic::raise",
				],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
			{
				label: "Testing",
				members: [
					"Algebraic::isPositive",
					"Algebraic::isNegative",
					"Algebraic::isZero",
					"Algebraic::isWholeNumber",
				],
			},
			{
				label: "Sign and rounding",
				members: [
					"Algebraic::absolute",
					"Algebraic::negate",
					"Algebraic::approximate",
					"Algebraic::round",
					"Algebraic::decimalExponent",
				],
			},
		],
	},
	{
		slug: "transcendental",
		title: "Transcendental",
		order: 70,
		sidebarGroup: "Numbers",
		description:
			"Exact numbers built on π and e, such as `Irrational.Pi`: arithmetic, testing, rounding and printing.",
		taughtOn: ["language/numbers"],
		// Checked against the Compiler: `3::isLessThan(Irrational.Pi)` prints `true`.
		note: "`compare(to:withPrecision:)` returns `Optional<Ordering>`, so `Transcendental` does not conform to `Comparable`. The ordering methods of [`Real`](/docs/library/irrational#comparing) accept one: `3::isLessThan(Irrational.Pi)` is `true`.",
		groups: [
			{
				label: "Equality and printing",
				members: [
					"Transcendental::is",
					"Transcendental::compare",
					"Transcendental::toString",
				],
				provided: ["isNot"],
			},
			{
				label: "Arithmetic",
				members: [
					"Transcendental::add",
					"Transcendental::subtract",
					"Transcendental::multiply",
					"Transcendental::divide",
				],
			},
			{
				label: "Testing",
				members: [
					"Transcendental::isPositive",
					"Transcendental::isNegative",
					"Transcendental::isZero",
					"Transcendental::isWholeNumber",
				],
			},
			{
				label: "Sign and rounding",
				members: [
					"Transcendental::absolute",
					"Transcendental::negate",
					"Transcendental::approximate",
					"Transcendental::round",
					"Transcendental::decimalExponent",
				],
			},
		],
	},
	{
		slug: "boolean",
		title: "Boolean",
		order: 80,
		sidebarGroup: "Core",
		description:
			"The methods on `true` and `false`: logic, comparison and printing.",
		taughtOn: ["language/method-calls", "language/conditions"],
		groups: [
			{
				label: "Equality, ordering and printing",
				members: [
					"Boolean::is",
					"Boolean::compare",
					"Boolean::toString",
				],
				provided: ["isNot"],
			},
			{
				label: "Logic",
				members: [
					"Boolean::negate",
					"Boolean::and",
					"Boolean::or",
					"Boolean::exclusiveOr",
				],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
				],
			},
		],
	},
	{
		slug: "string",
		title: "String",
		order: 90,
		sidebarGroup: "Core",
		description:
			"Text, measured in characters: searching, cutting, building, changing case, and comparing.",
		taughtOn: ["language/programs-and-values", "language/strings"],
		groups: [
			{
				label: "Creating",
				members: ["String::of"],
			},
			{
				label: "Equality, ordering and printing",
				members: ["String::is", "String::compare", "String::toString"],
				provided: ["isNot"],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
				],
			},
			{
				label: "Testing content",
				members: [
					"String::isEmpty",
					"String::hasCharacters",
					"String::isOneCharacter",
					"String::hasOnlyDigits",
					"String::hasOnlyLetters",
					"String::hasOnlyLettersOrDigits",
					"String::hasOnlyWhitespace",
				],
			},
			{
				label: "Searching",
				members: [
					"String::contains",
					"String::doesNotContain",
					"String::starts",
					"String::doesNotStart",
					"String::ends",
					"String::doesNotEnd",
					"String::firstIndex",
					"String::lastIndex",
					"String::everyIndex",
					"String::count",
				],
			},
			{
				label: "Reading",
				members: [
					"String::lines",
					"String::words",
					"String::length",
					"NonEmptyString::length",
					"String::characters",
					"NonEmptyString::characters",
					"String::character",
					"String::firstCharacter",
					"NonEmptyString::firstCharacter",
					"String::lastCharacter",
					"NonEmptyString::lastCharacter",
					"String::codePoints",
				],
			},
			{
				label: "Building",
				members: [
					"String::prepend",
					"String::append",
					"String::repeat",
					"NonEmptyString::repeat",
					"String::pad",
					"String::indent",
					"String::separate",
				],
			},
			{
				label: "Cutting",
				members: [
					"String::split",
					"String::trim",
					"String::slice",
					"String::remove",
					"String::truncate",
				],
			},
			{
				label: "Changing case and form",
				members: [
					"String::uppercase",
					"NonEmptyString::uppercase",
					"String::lowercase",
					"NonEmptyString::lowercase",
					"String::normalize",
					"String::replaceEvery",
					"String::replaceFirst",
					"String::reverse",
					"NonEmptyString::reverse",
					"String::capitalize",
					"String::quote",
				],
			},
		],
	},
	{
		slug: "list",
		title: "List",
		order: 130,
		sidebarGroup: "Collections",
		description:
			"Ordered collections of items: reading, searching, transforming, sorting and totalling, each method returning a new List.",
		taughtOn: ["language/lists", "language/iteration"],
		groups: [
			{
				label: "Creating",
				members: ["List::repeat", "List::of"],
			},
			{
				label: "Equality, ordering and printing",
				members: ["List::is", "List::compare", "List::toString"],
				provided: ["isNot"],
			},
			{
				label: "Comparing",
				members: [],
				provided: [
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
				],
			},
			{
				label: "Testing",
				members: [
					"List::hasItems",
					"List::isEmpty",
					"List::hasOnlyItems",
					"List::hasNoItems",
					"List::hasDuplicates",
					"List::isSorted",
				],
			},
			{
				label: "Searching",
				members: [
					"List::contains",
					"List::doesNotContain",
					"List::starts",
					"List::doesNotStart",
					"List::ends",
					"List::doesNotEnd",
					"List::firstIndex",
					"List::lastIndex",
					"List::everyIndex",
					"List::count",
				],
			},
			{
				label: "Reading",
				members: [
					"List::length",
					"NonEmptyList::length",
					"List::firstItem",
					"NonEmptyList::firstItem",
					"List::lastItem",
					"NonEmptyList::lastItem",
					"List::item",
					"List::indices",
					"NonEmptyList::indices",
					"List::onlyItem",
					"List::enumerate",
					"NonEmptyList::enumerate",
					"List::lowestItem",
					"NonEmptyList::lowestItem",
					"List::highestItem",
					"NonEmptyList::highestItem",
					"List::firstItems",
					"List::lastItems",
				],
			},
			{
				label: "Adding and replacing",
				members: [
					"List::prepend",
					"NonEmptyList::prepend",
					"List::append",
					"NonEmptyList::append",
					"List::insert",
					"List::replace",
					"NonEmptyList::replace",
					"List::pad",
				],
			},
			{
				label: "Removing",
				members: [
					"List::removeFirst",
					"List::remove",
					"List::removeEvery",
					"List::removeLast",
					"List::removeDuplicates",
					"NonEmptyList::removeDuplicates",
				],
			},
			{
				label: "Transforming",
				members: [
					"List::map",
					"NonEmptyList::map",
					"List::reduce",
					"NonEmptyList::reduce",
					"List::everyItem",
					"List::accumulate",
					"List::everyValue",
				],
			},
			{
				label: "Ordering",
				members: [
					"List::reverse",
					"NonEmptyList::reverse",
					"List::sort",
					"NonEmptyList::sort",
				],
			},
			{
				label: "Slicing and splitting",
				members: [
					"List::slice",
					"List::partition",
					"List::split",
					"NonEmptyList::split",
					"List::windows",
					"List::runs",
				],
			},
			{
				label: "Combining",
				members: ["List::join", "List::pair", "NonEmptyList::pair"],
			},
			{
				label: "Nested lists",
				members: [
					"NestedList::flatten",
					"NonEmptyNestedList::flatten",
					"NestedList::transpose",
				],
			},
			{
				label: "Lists of Optionals and Results",
				members: [
					"OptionalList::values",
					"ResultList::values",
					"OptionalList::allValues",
					"ResultList::allValues",
					"OptionalList::firstValue",
					"ResultList::reasons",
					"ResultList::partition",
				],
			},
			{
				label: "Grouping into a Dictionary",
				members: [
					"GroupedList::group",
					"GroupedNonEmptyList::group",
					"GroupedList::tally",
					"GroupedNonEmptyList::tally",
					"GroupedList::index",
					"GroupedNonEmptyList::index",
				],
			},
			{
				label: "Lists of numbers: totals",
				members: [
					"IntegerList::sum",
					"RationalList::sum",
					"NumberList::sum",
					"KeyedNumberList::sum",
					"IntegerList::product",
					"RationalList::product",
					"NumberList::product",
					"KeyedNumberList::product",
					"IntegerList::runningTotal",
					"RationalList::runningTotal",
					"NumberList::runningTotal",
				],
			},
			{
				label: "Lists of numbers: statistics",
				members: [
					"IntegerList::average",
					"RationalList::average",
					"NumberList::average",
					"KeyedNumberList::average",
					"NonEmptyIntegerList::average",
					"NonEmptyRationalList::average",
					"NonEmptyNumberList::average",
					"NonEmptyKeyedNumberList::average",
					"IntegerList::lowestNumber",
					"RationalList::lowestNumber",
					"NumberList::lowestNumber",
					"NonEmptyIntegerList::lowestNumber",
					"NonEmptyRationalList::lowestNumber",
					"NonEmptyNumberList::lowestNumber",
					"IntegerList::highestNumber",
					"RationalList::highestNumber",
					"NumberList::highestNumber",
					"NonEmptyIntegerList::highestNumber",
					"NonEmptyRationalList::highestNumber",
					"NonEmptyNumberList::highestNumber",
					"IntegerList::median",
					"RationalList::median",
					"NumberList::median",
					"NonEmptyIntegerList::median",
					"NonEmptyRationalList::median",
					"NonEmptyNumberList::median",
					"IntegerList::percentile",
					"RationalList::percentile",
					"NumberList::percentile",
					"NonEmptyIntegerList::percentile",
					"NonEmptyRationalList::percentile",
					"NonEmptyNumberList::percentile",
					"IntegerList::mode",
					"RationalList::mode",
					"NumberList::mode",
					"NonEmptyIntegerList::mode",
					"NonEmptyRationalList::mode",
					"NonEmptyNumberList::mode",
					"IntegerList::variance",
					"RationalList::variance",
					"NumberList::variance",
					"NonEmptyIntegerList::variance",
					"NonEmptyRationalList::variance",
					"NonEmptyNumberList::variance",
					"IntegerList::standardDeviation",
					"RationalList::standardDeviation",
					"NumberList::standardDeviation",
					"NonEmptyIntegerList::standardDeviation",
					"NonEmptyRationalList::standardDeviation",
					"NonEmptyNumberList::standardDeviation",
				],
			},
		],
	},
	{
		slug: "dictionary",
		title: "Dictionary",
		order: 140,
		sidebarGroup: "Collections",
		description:
			"Values found by key: reading, testing, changing entries and transforming, each change returning a new Dictionary.",
		taughtOn: ["language/dictionaries"],
		groups: [
			{
				label: "Creating",
				members: ["Dictionary::of"],
			},
			{
				label: "Equality and printing",
				members: ["Dictionary::is", "Dictionary::toString"],
				provided: ["isNot"],
			},
			{
				label: "Testing",
				members: [
					"Dictionary::isEmpty",
					"Dictionary::hasEntries",
					"Dictionary::hasKey",
					"Dictionary::hasValue",
					"Dictionary::hasOnlyEntries",
					"Dictionary::hasNoEntries",
				],
			},
			{
				label: "Reading",
				members: [
					"Dictionary::length",
					"NonEmptyDictionary::length",
					"Dictionary::value",
					"Dictionary::keys",
					"NonEmptyDictionary::keys",
					"Dictionary::values",
					"NonEmptyDictionary::values",
					"Dictionary::entries",
					"NonEmptyDictionary::entries",
					"Dictionary::firstEntry",
					"NonEmptyDictionary::firstEntry",
				],
			},
			{
				label: "Changing entries",
				members: [
					"Dictionary::set",
					"Dictionary::update",
					"Dictionary::remove",
					"Dictionary::removeEvery",
				],
			},
			{
				label: "Transforming",
				members: [
					"Dictionary::everyEntry",
					"Dictionary::map",
					"NonEmptyDictionary::map",
					"Dictionary::merge",
					"Dictionary::sort",
					"NonEmptyDictionary::sort",
					"Dictionary::count",
				],
			},
		],
		seeAlso: [
			"library/list#group",
			"library/list#tally",
			"library/list#index",
		],
	},
	{
		slug: "optional",
		title: "Optional",
		order: 160,
		sidebarGroup: "Missing Values and Errors",
		description:
			"A value that is there or is not, and the methods that test, read, transform and fall back from it.",
		taughtOn: ["language/optional"],
		groups: [
			{
				label: "Equality and printing",
				members: [
					"Optional::is",
					"Optional::isNot",
					"Optional::toString",
				],
			},
			{
				label: "Testing",
				members: ["Optional::hasValue", "Optional::isEmpty"],
			},
			{
				label: "Reading",
				members: ["Optional::value"],
			},
			{
				label: "Transforming",
				members: [
					"Optional::map",
					"Optional::andThen",
					"Optional::keep",
				],
			},
			{
				label: "Falling back",
				members: ["Optional::or"],
			},
			{
				label: "Combining and converting",
				members: [
					"Optional::pair",
					"Optional::toList",
					"Optional::toResult",
				],
			},
			{
				label: "Nested",
				members: ["NestedOptional::flatten"],
			},
		],
		seeAlso: [
			"library/list#values",
			"library/list#allValues",
			"library/list#firstValue",
		],
	},
	{
		slug: "result",
		title: "Result",
		order: 170,
		sidebarGroup: "Missing Values and Errors",
		description:
			"A value or the reason it is missing, and the methods that test, read, transform and recover from it.",
		taughtOn: ["language/result"],
		groups: [
			{
				label: "Equality and printing",
				members: ["Result::is", "Result::isNot", "Result::toString"],
			},
			{
				label: "Testing",
				members: ["Result::hasValue", "Result::hasFailed"],
			},
			{
				label: "Reading",
				members: ["Result::value", "Result::reason"],
			},
			{
				label: "Transforming",
				members: [
					"Result::map",
					"Result::andThen",
					"Result::mapFailure",
				],
			},
			{
				label: "Recovering and falling back",
				members: ["Result::recover", "Result::keep", "Result::or"],
			},
			{
				label: "Converting",
				members: ["Result::toList"],
			},
			{
				label: "Nested",
				members: ["NestedResult::flatten"],
			},
		],
		seeAlso: [
			"library/list#values",
			"library/list#reasons",
			"library/list#partition",
			"library/list#allValues",
		],
	},
	{
		slug: "record",
		title: "Record",
		order: 100,
		sidebarGroup: "Core",
		description:
			"The methods every record has: equality, printing and reading its keys.",
		taughtOn: ["language/records"],
		groups: [
			{
				label: "Equality and printing",
				members: ["Record::is", "Record::toString"],
				provided: ["isNot"],
			},
			{
				label: "Reading",
				members: ["Record::keys"],
			},
		],
	},
	{
		slug: "ordering",
		title: "Ordering",
		order: 110,
		sidebarGroup: "Core",
		description:
			"What `compare` returns, `#Less`, `#Equal` or `#Greater`, and `then` for ordering by a second key.",
		taughtOn: ["language/protocols", "language/lists"],
		groups: [
			{
				label: "The cases",
				members: [],
				provided: ["is", "toString", "cases", "isNot"],
			},
			{
				label: "Chaining",
				members: ["Ordering::then"],
			},
		],
	},
	{
		slug: "loop",
		title: "loop and Step",
		order: 270,
		sidebarGroup: "Asynchrony and Iteration",
		description:
			"The `loop` functions and `Step`: repeat a function while a condition holds, across a range of integers, or until it returns `#Done`.",
		taughtOn: ["language/iteration"],
		groups: [
			{
				label: "Predicate loops",
				members: ["loop::while", "loop::until"],
			},
			{
				label: "Counted loops",
				members: ["loop::through", "loop::upTo", "loop::downTo"],
			},
			{
				label: "Loops the body can stop",
				members: [
					"loop::step",
					"loop::through-step",
					"loop::upTo-step",
					"loop::downTo-step",
				],
			},
		],
	},
	{
		slug: "randomness",
		title: "Randomness",
		order: 250,
		sidebarGroup: "Input and Output",
		description:
			"A source of random values: seed one, draw Booleans, Integers, Rationals and Strings, and pick or shuffle.",
		taughtOn: ["language/tests"],
		groups: [
			{
				label: "Creating a source",
				members: ["Randomness::seeded"],
			},
			{
				label: "Drawing values",
				members: [
					"Randomness::drawBoolean",
					"Randomness::drawInteger",
					"Randomness::drawRational",
					"Randomness::drawString",
				],
			},
			{
				label: "Choosing from a List",
				members: ["Randomness::pick", "Randomness::shuffle"],
			},
		],
		seeAlso: ["library/protocols#Generatable"],
	},
	{
		slug: "terminal",
		title: "Terminal",
		order: 210,
		sidebarGroup: "Input and Output",
		description:
			"Printing for the program's reader, inspecting for its author, and reading its input.",
		taughtOn: ["language/programs-and-values"],
		groups: [
			{
				label: "Writing",
				members: ["Terminal::print", "Terminal::write"],
			},
			{
				label: "Inspecting",
				members: ["Terminal::inspect", "Terminal::describe"],
			},
			{
				label: "Reading input",
				members: [
					"Terminal::readLine",
					"Terminal::readAll",
					"Terminal::ask",
				],
			},
		],
	},
	{
		slug: "future",
		title: "Future",
		order: 260,
		sidebarGroup: "Asynchrony and Iteration",
		description:
			"Work that has not run: a description to start, and one run of it to wait for.",
		taughtOn: ["language/asynchrony"],
		towerLabel: "The timer",
		groups: [
			{
				label: "Describing work",
				members: ["Async::deferred", "Timer::sleep"],
			},
			{
				label: "Building on a Future",
				members: [
					"Future::map",
					"Future::andThen",
					"Future::within",
					"ResultFuture::attempt",
				],
			},
			{
				label: "Several at once",
				members: [
					"FutureList::inSequence",
					"FutureList::all",
					"NonEmptyFutureList::race",
					"ResultFutureList::firstValue",
				],
			},
			{
				label: "Reading a run",
				members: ["Started::map", "Started::within"],
			},
		],
	},
	{
		slug: "http",
		title: "Http",
		order: 230,
		sidebarGroup: "Input and Output",
		description:
			"Requests to other hosts through the host's `http`, as work that has not run: what to send, what comes back, and why sometimes nothing does.",
		taughtOn: ["language/asynchrony"],
		towerLabel: "Either side of a request",
		groups: [
			{
				label: "Sending a request",
				members: ["Http::send"],
			},
			{
				label: "Answering without a host",
				members: ["Http::answering"],
			},
			{
				label: "The verbs",
				members: [
					"Http::get",
					"Http::post",
					"Http::put",
					"Http::patch",
					"Http::delete",
					"Http::head",
				],
			},
			{
				label: "Reading the answer",
				members: ["Response::isSuccessful", "Response::header"],
			},
			{
				label: "Reading a failure",
				members: ["HttpFailure::toString"],
			},
		],
	},
	{
		slug: "instant",
		title: "Instant",
		order: 180,
		sidebarGroup: "Time",
		description:
			"Exact points and lengths of time, and the host's `clock`, which reads the current one.",
		taughtOn: ["language/modules"],
		towerLabel: "Points, lengths and the clock",
		groups: [
			{
				label: "Creating",
				members: [
					"Duration::of",
					"Instant::Epoch",
					"Instant::parse",
					"Clock::frozen",
				],
			},
			{
				label: "Comparing",
				members: [
					"Duration::is",
					"Duration::compare",
					"Instant::is",
					"Instant::compare",
				],
				provided: [
					"isNot",
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
			{
				label: "Converting",
				members: [
					"Duration::toString",
					"Instant::toString",
					"Duration::total",
				],
			},
			{
				label: "Arithmetic",
				members: [
					"Duration::add",
					"Duration::subtract",
					"Duration::multiply",
					"Duration::negate",
					"Instant::add",
					"Instant::subtract",
				],
			},
			{
				label: "Testing",
				members: ["Duration::isNegative", "Duration::isZero"],
			},
			{
				label: "Reading",
				members: [
					"TimeUnit::nanoseconds",
					"Instant::since",
					"Instant::until",
				],
			},
			{
				label: "Reading in a zone",
				members: ["Instant::dateTime"],
			},
			{
				label: "Reading the clock",
				members: ["Clock::now", "Clock::zone", "Clock::today"],
			},
		],
	},
	{
		slug: "date",
		title: "Date",
		order: 190,
		sidebarGroup: "Time",
		description:
			"Calendar dates and times of day in no zone: building, reading, moving and comparing them.",
		taughtOn: ["language/modules"],
		towerLabel: "Dates and times of day",
		groups: [
			{
				label: "Creating",
				members: [
					"Date::of",
					"Date::parse",
					"Time::of",
					"Time::parse",
					"Time::Midnight",
				],
			},
			{
				label: "Comparing",
				members: [
					"Date::is",
					"Date::compare",
					"Time::is",
					"Time::compare",
				],
				provided: [
					"isNot",
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
			{
				label: "Converting",
				members: ["Date::toString", "Time::toString"],
			},
			{
				label: "Moving",
				members: ["Date::add", "Time::add"],
			},
			{
				label: "Reading",
				members: [
					"Date::year",
					"Date::month",
					"Date::day",
					"Date::weekday",
					"Date::until",
					"Time::hour",
					"Time::minute",
					"Time::second",
					"Month::number",
					"Weekday::number",
				],
			},
			{
				label: "Joining",
				members: ["Date::at"],
			},
		],
	},
	{
		slug: "date-time",
		title: "DateTime",
		order: 200,
		sidebarGroup: "Time",
		description:
			"A date and a time of day on a wall clock, and the zones that turn one into an Instant and back.",
		taughtOn: ["language/modules"],
		towerLabel: "Wall-clock readings and zones",
		groups: [
			{
				label: "Creating",
				members: ["DateTime::parse", "Zone::Utc", "Zone::named"],
			},
			{
				label: "Comparing",
				members: ["DateTime::is", "DateTime::compare", "Zone::is"],
				provided: [
					"isNot",
					"isLessThan",
					"isLessThanOrEqualTo",
					"isGreaterThan",
					"isGreaterThanOrEqualTo",
					"isBetween",
					"clamp",
				],
			},
			{
				label: "Converting",
				members: ["DateTime::toString", "Zone::toString"],
			},
			{
				label: "Moving",
				members: ["DateTime::add"],
			},
			{
				label: "Reading",
				members: ["DateTime::date", "DateTime::time"],
			},
			{
				label: "Zones",
				members: ["DateTime::instant", "Zone::offset"],
			},
		],
	},
	{
		slug: "set",
		title: "Set",
		order: 150,
		sidebarGroup: "Collections",
		description:
			"Items that each occur once: building, testing, adding and removing items, and the union, intersection and difference of two Sets.",
		taughtOn: ["language/dictionaries"],
		groups: [
			{
				label: "Creating",
				members: ["Set::of", "Set::empty"],
			},
			{
				label: "Equality and printing",
				members: ["Set::is", "Set::toString"],
				provided: ["isNot"],
			},
			{
				label: "Testing",
				members: [
					"Set::isEmpty",
					"Set::hasItems",
					"Set::hasOnlyItems",
					"Set::hasNoItems",
					"Set::contains",
					"Set::doesNotContain",
				],
			},
			{
				label: "Reading",
				members: ["Set::length", "Set::toList"],
			},
			{
				label: "Changing items",
				members: [
					"Set::insert",
					"Set::remove",
					"Set::removeEvery",
					"Set::everyItem",
					"Set::map",
				],
			},
		],
	},
	{
		slug: "files",
		title: "Files",
		order: 220,
		sidebarGroup: "Input and Output",
		description:
			"The host's `files`, read and written as work that has not run, and a store in memory that a test runs with.",
		taughtOn: ["language/modules"],
		towerLabel: "Paths, text and why a file was not reached",
		groups: [
			{
				label: "Creating",
				members: ["Files::holding"],
			},
			{
				label: "Reading",
				members: ["Files::readText", "Files::exists", "Files::list"],
			},
			{
				label: "Writing",
				members: ["Files::writeText", "Files::append", "Files::remove"],
			},
			{
				label: "Reading a failure",
				members: ["FileFailure::toString"],
			},
		],
	},
	{
		slug: "json",
		title: "Json",
		order: 240,
		sidebarGroup: "Input and Output",
		description:
			"Decoders that read JSON into a Program's own types, the tree a JSON text reads as, and why a text was refused.",
		taughtOn: ["guides/reading-json"],
		towerLabel: "Decoders, the tree and why a text was refused",
		groups: [
			{
				label: "The leaves",
				members: [
					"Decoder::Text",
					"Decoder::Integer",
					"Decoder::Rational",
					"Decoder::Number",
					"Decoder::Boolean",
					"Decoder::Null",
					"Decoder::Raw",
				],
			},
			{
				label: "Structure",
				members: [
					"Decoder::list",
					"Decoder::dictionary",
					"Decoder::oneOf",
					"Decoder::of",
					"Decoder::combine",
				],
			},
			{
				label: "Placing",
				members: ["Decoder::member", "Decoder::item"],
			},
			{
				label: "Reshaping and refusing",
				members: [
					"Decoder::map",
					"Decoder::attempt",
					"Decoder::keep",
					"Decoder::andThen",
				],
			},
			{
				label: "Absence",
				members: ["Decoder::optional", "Decoder::or"],
			},
			{
				label: "Running",
				members: ["Decoder::decode"],
			},
			{
				label: "The tree",
				members: ["Json::parse", "Json::toString"],
				provided: ["is", "isNot"],
			},
			{
				label: "Reading a failure",
				members: ["JsonFailure::toString"],
			},
		],
	},
	{
		slug: "protocols",
		title: "Protocols",
		order: 120,
		sidebarGroup: "Core",
		description:
			"The six protocols of the standard library: what each one requires, what it provides, and who conforms.",
		taughtOn: ["language/protocols"],
		groups: [],
	},
]
