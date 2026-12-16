// Functions a JavaScript file exports, called through the boundary.

import {
	from javascript "./imported.js" {
		/// Waits a turn, then answers the text.
		later(_ text: String) -> Future<String>
		/// Answers a number, not the String it is declared to.
		miscounted(_ text: String) -> String
		/// Joins the words of the text with the separator.
		slug(_ text: String, separator: String = "-") -> String
	}
}

implementation {
	function slugged(_ text: String) -> String {
		<- slug(text)
	}

	function snaked(_ text: String) -> String {
		<- slug(text, separator "_")
	}

	function waited(_ text: String) -> Future<String> {
		<- later(text)
	}
}

export {
	miscounted
	slugged
	snaked
	waited
}
