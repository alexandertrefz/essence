import type { AlgebraicType } from "./Algebraic"
import { createAlgebraic } from "./Algebraic"
import type { TranscendentalType } from "./Transcendental"
import { createTranscendental } from "./Transcendental"

// The `Irrational` Namespace of `essence:irrational`: the exact constants.

// #region Constants

export const Pi = createTranscendental({ numerator: 0n, denominator: 1n }, [
	{ base: "π", coefficient: { numerator: 1n, denominator: 1n } },
]) as TranscendentalType
export const Tau = createTranscendental({ numerator: 0n, denominator: 1n }, [
	{ base: "π", coefficient: { numerator: 2n, denominator: 1n } },
]) as TranscendentalType
export const E = createTranscendental({ numerator: 0n, denominator: 1n }, [
	{ base: "e", coefficient: { numerator: 1n, denominator: 1n } },
]) as TranscendentalType
export const GoldenRatio = createAlgebraic(
	{ numerator: 1n, denominator: 2n },
	{ numerator: 1n, denominator: 2n },
	5n,
) as AlgebraicType

// #endregion
