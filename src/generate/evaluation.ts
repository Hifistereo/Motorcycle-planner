import { analyseRoute } from '../analysis'
import type { RouteResult } from '../types'
import { detectBacktracking, sharedGeometry } from './backtracking'
import { shapeMetrics } from './overlap'
export function evaluateRoute(route: RouteResult) {
  return { analysis: analyseRoute(route), shape: shapeMetrics(route.coordinates), backtracking: detectBacktracking(route.coordinates) }
}
export type Evaluation = ReturnType<typeof evaluateRoute>
export type AnalysisJob = { kind: 'evaluate'; route: RouteResult } | { kind: 'similar'; routes: RouteResult[] }
export function runAnalysisJob(job: AnalysisJob): Evaluation | number[] {
  if (job.kind === 'evaluate') return evaluateRoute(job.route)
  const selected: number[] = []
  job.routes.forEach((route, i) => {
    if (!selected.some((j) => sharedGeometry(route.coordinates, job.routes[j]!.coordinates) >= 0.85)) selected.push(i)
  })
  return selected.slice(0, 3)
}
export function createEvaluator(signal?: AbortSignal) {
  const cache = new WeakMap<RouteResult, Promise<Evaluation>>()
  const worker = typeof Worker !== 'undefined' ? new Worker(new URL('./evaluation.worker.ts', import.meta.url), { type: 'module' }) : undefined
  let sequence = 0
  const pending = new Map<number, { resolve: (value: Evaluation | number[]) => void; reject: (error: Error) => void }>()
  const close = () => {
    worker?.terminate()
    for (const task of pending.values()) task.reject(new DOMException('Cancelled', 'AbortError'))
    pending.clear(); signal?.removeEventListener('abort', close)
  }
  signal?.addEventListener('abort', close, { once: true })
  if (worker) {
    worker.onmessage = (event: MessageEvent<{ id: number; value?: Evaluation | number[]; error?: string }>) => {
      const task = pending.get(event.data.id)
      if (!task) return
      pending.delete(event.data.id)
      if (event.data.error) task.reject(new Error(event.data.error))
      else task.resolve(event.data.value!)
    }
    worker.onerror = (event) => {
      for (const task of pending.values()) task.reject(new Error(event.message || 'Route analysis failed'))
      pending.clear()
    }
  }
  const run = async (job: AnalysisJob) => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    if (!worker) return runAnalysisJob(job)
    return new Promise<Evaluation | number[]>((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject }); worker.postMessage({ id, job })
    })
  }
  return { evaluate: (route: RouteResult) => {
      let result = cache.get(route)
      if (!result) { result = run({ kind: 'evaluate', route }) as Promise<Evaluation>; cache.set(route, result) }
      return result
    },
    distinct: async (routes: RouteResult[]) => await run({ kind: 'similar', routes }) as number[], close }
}
