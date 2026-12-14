implementation {
	choice Tree {
		Leaf,
		Node { left: Tree, right: Tree },
	}

	type Json = String | Integer | List<Json> | Dictionary<String, Json>

	type Rose = { label: String, children: List<Rose> }

	choice Chain<Item> {
		End,
		Link { item: Item, rest: Chain<Item> },
	}

	function size(of tree: Tree) -> Integer {
		<- match tree -> Integer {
			case #Leaf { <- 1 }
			case #Node({ left, right }) {
				<- size(of left)::add(size(of right))::add(1)
			}
		}
	}

	function mirror(_ tree: Tree) -> Tree {
		<- match tree -> Tree {
			case #Leaf { <- #Leaf }
			case #Node({ left, right }) {
				<- #Node({ left = mirror(right), right = mirror(left) })
			}
		}
	}

	function weight(_ json: Json) -> Integer {
		<- match json -> Integer {
			case List<Json> {
				<- @::map((item) { <- weight(item) })::sum()::add(1)
			}
			case Dictionary<String, Json> {
				<- @::values()::map((item) { <- weight(item) })::sum()::add(1)
			}
			case _ { <- 1 }
		}
	}

	function count(of rose: Rose) -> Integer {
		<- rose.children::map((child) { <- count(of child) })::sum()::add(1)
	}

	function chain(upTo count: Integer) -> Chain<Integer> {
		if count::isLessThan(1) {
			<- #End
		} else {
			<- #Link({ item = count, rest = chain(upTo count::subtract(1)) })
		}
	}

	function deepChain(_ depth: Integer) -> Chain<Integer> {
		constant empty: Chain<Integer> = #End

		<- loop(from 1, through depth, startingWith empty, (index, chain) {
			<- #Link({ item = index, rest = chain })
		})
	}

	function first(of chain: Chain<Integer>) -> Integer {
		<- match chain -> Integer {
			case #Link({ item }) { <- item }
			case #End            { <- 0 }
		}
	}

	function same(_ json: Json) -> Json {
		<- json
	}
}

export {
	Chain
	Json
	Rose
	Tree
	chain
	count
	deepChain
	first
	mirror
	same
	size
	weight
}
