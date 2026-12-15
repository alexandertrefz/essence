import {
	from host {
		random
		terminal
	}
}

implementation {
	constant greeting = terminal::print("loaded")

	constant lucky = random::drawInteger(between 1, and 1000000)
}

export {
	lucky
}
