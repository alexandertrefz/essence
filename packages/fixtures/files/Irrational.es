import {
	from "essence:irrational" {
		Algebraic
		Exact
		Irrational
		Real
		Transcendental
	}
}

implementation {

	// Square roots in the Prelude are approximate: a Rational to 20 places
	// unless told otherwise. A perfect square stays exact. A written receiver
	// proves its own sign, so each of these answers a number rather than an
	// Optional.
	Terminal.inspect(9::squareRoot())
	Terminal.inspect(9/4::squareRoot())
	Terminal.inspect(2::squareRoot(toPlaces 5))

	// A negative has no real root, and a receiver the Program computes might
	// be one — so that answer is an Optional and `Terminal.inspect` shows the
	// whole of it.
	constant computedNegative = 0::subtract(4)

	Terminal.inspect(computedNegative::squareRoot())

	// The constants are approximate in the Prelude too.
	Terminal.inspect(Number.pi(toPlaces 5))
	Terminal.inspect(Number.e(toPlaces 3))

	// The exact root lives in `essence:irrational`. Perfect squares collapse to
	// whole numbers, everything else stays exact and symbolic.
	Terminal.inspect(9::exactSquareRoot())
	Terminal.inspect(12::exactSquareRoot())

	constant rootTwo = 2::exactSquareRoot(defaultingTo 0)

	Terminal.inspect(match rootTwo -> String {
		case Algebraic {
			// The round-trip is exact: √2 · √2 is exactly 2.
			Terminal.inspect(@::multiply(with @))

			// Arithmetic stays symbolic.
			Terminal.inspect(@::add(1))
			Terminal.inspect(@::multiply(with 3))

			// Dividing by an Irrational can never fail — the answer is not an
			// Optional at all.
			Terminal.inspect(1::divide(by @))

			// Ordering is exact, too: √2 is below 3/2.
			Terminal.inspect(@::compare(to 3/2)::toString())

			<- @::toString()
		}

		case Integer  { <- @::toString() }
		case Rational { <- @::toString() }
	})

	// π and τ are exact Transcendentals, not approximations.
	Terminal.inspect(Irrational.Pi)
	Terminal.inspect(Irrational.Tau)

	// Proportional Transcendentals divide exactly: τ / π = 2.
	Terminal.inspect(Irrational.Tau::divide(by Irrational.Pi))

	// Numeric equality reaches across representations.
	Terminal.inspect(Irrational.Pi::multiply(with 2)::is(Irrational.Tau))

	// Comparing π against 22/7 is exact and total — the classic bound.
	Terminal.inspect(Irrational.Pi::compare(to 22/7)::toString())

	// The whole tower is comparable through `Real`, across any two kinds. An
	// Integer against π, a Rational against π, two Transcendentals. The four
	// inequalities are `Comparable`'s, and Integer's own entries reject a
	// Transcendental — so each question across two kinds falls to the
	// covering `Real`, which answers it.
	Terminal.inspect(3::isLessThan(Irrational.Pi)) // true  (3 < π)
	Terminal.inspect(4::isLessThan(Irrational.Pi)) // false (4 > π)
	Terminal.inspect(22/7::isGreaterThan(Irrational.Pi)) // true  (22/7 > π)
	Terminal.inspect(Irrational.Pi::isLessThan(Irrational.Tau)) // true  (π < 2·π)
	Terminal.inspect(Irrational.Tau::isGreaterThanOrEqualTo(Irrational.Pi))

	// An Integer adds across the whole tower, staying exact.
	Terminal.inspect(1::add(Irrational.Pi)) // 1 + π

	// Euler's number is exact too — the slice holds `a + b·π + c·e`, so π
	// and e coexist symbolically, and enclosures decide their order.
	Terminal.inspect(Irrational.E)
	Terminal.inspect(Irrational.E::isLessThan(Irrational.Pi)) // true (e ≈ 2.718 < π)
	Terminal.inspect(Irrational.Pi::add(Irrational.E)) // π + e, exact and symbolic

	// π and e are not proportional, so their quotient has no exact form yet.
	Terminal.inspect(Irrational.Pi::divide(by Irrational.E))

	// The golden ratio is Algebraic — `(1 + √5) / 2` — and satisfies its
	// defining identity exactly: φ² is φ + 1.
	Terminal.inspect(Irrational.GoldenRatio)
	Terminal.inspect(
		Irrational.GoldenRatio::multiply(with Irrational.GoldenRatio),
	) // φ² …
	Terminal.inspect(Irrational.GoldenRatio::add(1)) // … is φ + 1

	// An Integer against √2, through `Real` — √2 ≈ 1.414.
	Terminal.inspect(match 2::exactSquareRoot(defaultingTo 0) -> String {
		case Algebraic {
			<- "1 < √2: {1::isLessThan(@)}, 2 > √2: {
				2::isGreaterThan(@)
			}, 1 + √2 = {1::add(@)}"
		}
		case Integer  { <- "collapsed" }
		case Rational { <- "collapsed" }
	})

	// `Irrational` names exactly the Union of the two irrational Types, and
	// `Real` the whole tower.
	constant someIrrational: Irrational = Irrational.Pi
	constant someReal: Real             = 1/2

	Terminal.inspect(match someIrrational -> String {
		case Algebraic      { <- "algebraic" }
		case Transcendental { <- "transcendental" }
	})
	Terminal.inspect(someReal::isLessThan(Irrational.Pi))
}
