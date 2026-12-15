declarations {

	// The one way to build a future out of nothing. Everything else builds one
	// from a future it already has. A completing body wraps what it waits for,
	// `start` runs one and `complete` reads one. So a Program with no native
	// answering a Future could not write one down at all. `deferred` is the base
	// case the rest rests on: a computation to carry out later, here.

	/// Work a Program describes for later.
	namespace Async {
		/// Answers a Future that runs the given Function when it is started.
		///
		/// Nothing runs while the Future is being built. Each start calls the Function again, so two starts answer two values, and a Function reading something that changes reads it at each start.
		///
		/// The Function runs on the Program's own thread, from beginning to end, with nothing else in between. It is the way to describe a computation as work rather than to carry one out somewhere else.
		///
		/// @example
		///   constant answer = Async.deferred(() { <- 6::multiply(with 7) })
		///
		///   constant first = complete answer
		///   constant second = complete answer
		///
		///   expect first::is(42)
		///   expect second::is(42)
		///
		/// @param _ — the computation to run when the Future is started
		/// @returns — a Future answering what the computation answers.
		static deferred<Value>(_ compute: () -> Value) -> Future<Value>
	}

	// A timer is a capability, as a terminal is: a Module reaches one only
	// through `from host { timer }` or a Parameter. Its one primitive is the
	// wait, and the Method of the same name is written on it. See
	// "Capabilities" in packages/compiler/src/enricher/DEVELOPMENT.md.

	/// The host's timer: how a Program waits.
	///
	/// A Module reaches it by naming it in `from host { timer }`, or by taking one as a Parameter.
	type Timer = distinct { sleep: (_ milliseconds: Integer) -> Future<{}> }

	namespace Timer for Timer {
		/// Answers a Future that waits the given number of milliseconds.
		///
		/// Nothing waits while the Future is being built. Each start waits again, so a Future that is started twice waits twice.
		///
		/// A wait that is stopped never answers. The runs that `within` and `race` leave behind are stopped, and what one would have answered is never read.
		///
		/// @param milliseconds — how long to wait
		/// @returns — a Future answering nothing, once the time has passed.
		sleep(milliseconds duration: Integer) -> Future<{}> {
			<- @.sleep(duration)
		}
	}
}

export {
	Async
	opaque Timer
}
