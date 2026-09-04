// Vite inlines the profile so the client can upload it verbatim when the
// server turns out not to support `profile:` parameter overrides.
import motorcycleProfile from './motorcycle.brf?raw'

export const MOTORCYCLE_PROFILE_NAME = 'motorcycle'
export const MOTORCYCLE_PROFILE_TEXT: string = motorcycleProfile
