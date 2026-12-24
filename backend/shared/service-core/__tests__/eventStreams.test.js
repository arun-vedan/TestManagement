const { EVENT_STREAMS } = require('../eventStreams');

// RS-01: the orchestrator publishes finished stored-test jobs on this stream,
// and testPlanExecutionService consumes it. Both must spell it the same way.
test('the automation result stream is named once, here', () => {
  expect(EVENT_STREAMS.AUTOMATION_RESULT).toBe('automation-result');
});
