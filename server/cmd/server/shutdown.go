package main

// shutdownSequence is every teardown step, in the order it must run. A nil step
// is skipped, which is what lets a deployment without a metrics server or
// without channels use the same sequence.
type shutdownSequence struct {
	// StopAutopilot first: it schedules work the rest of the system performs.
	StopAutopilot func()

	// Drain the internal maintenance listener while the primary pool is alive.
	DrainMaintenance func()

	// Drain HTTP handlers before stopping workers.
	DrainHTTP func()

	// CancelWorkers cancels the sweeper context every background loop is
	// bound to, including the channel supervisor.
	CancelWorkers func()

	// StopHeartbeats flushes the final batch of queued heartbeat bumps.
	StopHeartbeats func()

	JoinWebhookWorker func()
	JoinWeixin        func()

	// JoinChannelSupervisor waits for the per-installation goroutines so the
	// lease renewer can issue a final release before exit; without it the next
	// replica waits out the whole LeaseTTL after a redeploy.
	JoinChannelSupervisor func()

	// DrainChannelRouter flushes debounced run triggers and joins in-flight
	// outbound replies, now that no supervisor is delivering inbound events.
	DrainChannelRouter func()

	StopMetricsServer func()
	StopProfiling     func()
}

// run performs the sequence. The order here IS the contract.
func (s shutdownSequence) run() {
	for _, step := range []func(){
		s.StopAutopilot,
		s.DrainMaintenance,
		s.DrainHTTP,
		s.CancelWorkers,
		s.StopHeartbeats,
		s.JoinWebhookWorker,
		s.JoinWeixin,
		s.JoinChannelSupervisor,
		s.DrainChannelRouter,
		s.StopMetricsServer,
		s.StopProfiling,
	} {
		if step != nil {
			step()
		}
	}
}
