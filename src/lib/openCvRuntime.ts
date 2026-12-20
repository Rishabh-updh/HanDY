import type { CV } from '@techstark/opencv-js'

export type OpenCv = CV & {
  onRuntimeInitialized?: () => void
  onAbort?: (reason: unknown) => void
}

let runtimePromise: Promise<OpenCv> | undefined

export function loadOpenCv(): Promise<OpenCv> {
  if (runtimePromise) return runtimePromise

  runtimePromise = import('@techstark/opencv-js').then(
    ({ default: cvModule }) =>
      new Promise<OpenCv>((resolve, reject) => {
        const module = cvModule as OpenCv | Promise<OpenCv>

        Promise.resolve(module).then((cv) => {
          if (cv.Mat) {
            resolve(cv)
            return
          }

          const onRuntimeInitialized = cv.onRuntimeInitialized
          const onAbort = cv.onAbort

          cv.onRuntimeInitialized = () => {
            onRuntimeInitialized?.()
            resolve(cv)
          }
          cv.onAbort = (reason) => {
            onAbort?.(reason)
            reject(new Error(`OpenCV.js failed to initialize: ${String(reason)}`))
          }
        }, reject)
      }),
    (error: unknown) => Promise.reject(error),
  )

  return runtimePromise
}
