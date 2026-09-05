import { runAnalysisJob, type AnalysisJob } from './evaluation'
self.onmessage = (event: MessageEvent<{ id: number; job: AnalysisJob }>) => {
  try { self.postMessage({ id: event.data.id, value: runAnalysisJob(event.data.job) }) }
  catch (error) { self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : 'Route analysis failed' }) }
}
