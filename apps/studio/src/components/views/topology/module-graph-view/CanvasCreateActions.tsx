import { Plus } from "lucide-react";
import { Button } from "../../../ui/button";

/** The canvas's standing "Add resource" control. */
export function AddResourceButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="outline" size="sm" className="bg-white dark:bg-zinc-900" onClick={onClick}>
      <Plus />
      Add resource
    </Button>
  );
}

/**
 * What a module canvas with nothing drawn offers: where to start. With nothing
 * imported, importing a module is offered first; once something is, creating a
 * resource is.
 */
export function EmptyCanvasActions({
  hasImports,
  beside = false,
  onAddResource,
  onAddImport,
}: {
  hasImports: boolean;
  /** Something else is drawn in the middle of the canvas, so the actions sit below it. */
  beside?: boolean;
  onAddResource: () => void;
  /** Absent where an import cannot be added. */
  onAddImport?: () => void;
}) {
  return (
    <div
      className={`pointer-events-none absolute inset-0 z-10 flex justify-center p-6 ${beside ? "items-end pb-16" : "items-center"}`}
    >
      <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 text-center">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          {hasImports
            ? "Nothing here yet. Add a resource from the modules you imported."
            : "Start by importing a module — an HTTP server, a database, a queue…"}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {onAddImport && (
            <Button size="sm" variant={hasImports ? "outline" : "default"} onClick={onAddImport}>
              <Plus />
              Add import
            </Button>
          )}
          <Button size="sm" variant={hasImports || !onAddImport ? "default" : "outline"} onClick={onAddResource}>
            <Plus />
            Add resource
          </Button>
        </div>
      </div>
    </div>
  );
}
