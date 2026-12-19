import {
	from host { terminal }
}

implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}

	constant lowest = 3
	constant total  = double(double(lowest))
	constant within = total::isBetween(10, and 20)

	terminal::print("{total} {within}")
}
