// A value comment, `//?` at the end of a Statement, asks a test compile for the
// Statement's value. It reaches the editor as a `probe` event. To a build it
// is an ordinary Comment.
//
// The token stream records where each one stands on the parser's Program, in
// `valueComments`. The formatter's tree comparison leaves that list out, since
// formatting may move a Comment to another line. A probe needs only the line.
export const VALUE_COMMENT = "//?"
