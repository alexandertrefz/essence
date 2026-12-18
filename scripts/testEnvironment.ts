// Takes away what GitHub sets for a step, preloaded by `bunfig.toml` into each test
// process. The command line writes annotations, colours and a job summary where it
// sees these, and a spec that wants them sets its own.
delete process.env.GITHUB_ACTIONS
delete process.env.GITHUB_STEP_SUMMARY
