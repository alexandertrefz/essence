import {
	from host { terminal }
	from "./Vault.es" {
		Badge
		Badges
		Clearance
		Pass
		admitted
		cleared
	}
}

implementation {
	// opaque-internals — Vault.es exports 'Badge' opaque, so only Vault.es
	// builds one.
	constant forged = Badge("guest")

	// opaque-internals — a Pass's members stay inside Vault.es.
	function holderOf(_ pass: Pass) -> String {
		<- pass.holder
	}

	// assignment-type-mismatch — outside Vault.es a Badge does not pass as the
	// String it holds.
	constant spelled: String = Badges.issued(to "ada")

	// cases-not-exported — Clearance is opaque, so its Cases are too.
	constant clearance: Clearance = cleared()
	constant level = match clearance -> Integer {
		case #High { <- @.level }
		case _     { <- 0 }
	}

	terminal::print(holderOf(admitted("ada")))
}
