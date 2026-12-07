import { useState } from 'react'
import type { AppSettings } from '../model'
import { usePageControlPlane } from '../control-plane/context'
import type { DesktopControlPlanes } from '../control-plane/use-desktop-control-planes'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog'
import { Button } from './ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog'

interface SettingsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: AppSettings
  onChange: React.Dispatch<React.SetStateAction<AppSettings>>
}

export function SettingsModal({ open, onOpenChange, settings, onChange }: SettingsModalProps) {
  const { desktop } = usePageControlPlane()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-120">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Choose where Studio finds modules and starters.</DialogDescription>
        </DialogHeader>

        <div>
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Manifest Cache
          </p>
          <p className="mb-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Resolves <code>oci://</code> imports. Leave empty for the public default
            (manifests.telo.sh); point a self-hosted hub&apos;s bucket here.
          </p>
          <input
            type="text"
            placeholder="https://manifests.telo.sh"
            value={settings.manifestCacheUrl ?? ''}
            onChange={e => {
              const manifestCacheUrl = e.target.value
              onChange(s => ({ ...s, manifestCacheUrl: manifestCacheUrl || undefined }))
            }}
            className="w-full rounded border border-zinc-300 bg-white px-3 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
          />
        </div>

        <div className="mt-6">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Hub
          </p>
          <p className="mb-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Federated import autocomplete (ref search &amp; version lists). Leave
            empty for the public default (telo.sh); point a self-hosted hub here.
          </p>
          <input
            type="text"
            placeholder="https://telo.sh"
            value={settings.hubUrl ?? ''}
            onChange={e => {
              const hubUrl = e.target.value
              onChange(s => ({ ...s, hubUrl: hubUrl || undefined }))
            }}
            className="w-full rounded border border-zinc-300 bg-white px-3 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
          />
        </div>

        <div className="mt-6">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Starters
          </p>
          <p className="mb-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Starter gallery source (must serve <code>starters.json</code> and the
            referenced manifests over CORS). Leave empty to use the gallery of the telo version the workspace is edited against.
          </p>
          <input
            type="text"
            placeholder="Custom starters base URL"
            value={settings.startersBaseUrl ?? ''}
            onChange={e => {
              const startersBaseUrl = e.target.value
              onChange(s => ({ ...s, startersBaseUrl: startersBaseUrl || undefined }))
            }}
            className="w-full rounded border border-zinc-300 bg-white px-3 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
          />
        </div>

        {desktop && <RemoveLocalData desktop={desktop} />}
      </DialogContent>
    </Dialog>
  )
}

/** **Remove local data…**: what Studio keeps on this computer, deleted before
 *  Studio itself is removed. */
function RemoveLocalData({ desktop }: { desktop: DesktopControlPlanes }) {
  const [confirming, setConfirming] = useState(false)
  const [removal, setRemoval] = useState<{ busy: boolean; problem: string | null }>({ busy: false, problem: null })
  const remove = () => {
    setRemoval({ busy: true, problem: null })
    desktop.removeLocalData().then(
      () => setRemoval({ busy: false, problem: null }),
      (err: unknown) => setRemoval({ busy: false, problem: err instanceof Error ? err.message : String(err) }),
    )
  }
  return (
    <div className="mt-6">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        Local data
      </p>
      <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
        Remove local data…
      </Button>
      <AlertDialog open={confirming} onOpenChange={(open) => !removal.busy && setConfirming(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove local data?</AlertDialogTitle>
            <AlertDialogDescription>
              Studio stops what runs on this computer, deletes everything it keeps for it here — its sessions and
              their files included — and the list of servers, forgets every sign-in it keeps in this
              computer&apos;s credential store, and quits. Use this before removing Studio from this computer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removal.problem && <p className="text-sm whitespace-pre-wrap text-destructive">{removal.problem}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removal.busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={removal.busy}
              onClick={(event) => {
                event.preventDefault()
                remove()
              }}
            >
              {removal.busy ? 'Removing…' : 'Remove and quit'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
