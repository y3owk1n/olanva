import type { ReactElement, ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";

// Asks before a destructive action. The trigger is the button the user pressed. A control with a
// state of its own, such as a switch, opens it by open instead.
export function Confirm({ title, description, action, onConfirm, children, open, onOpenChange }: { title: string; description?: ReactNode; action: string; onConfirm: () => void; children?: ReactElement; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  return (
    <AlertDialog {...(open !== undefined && { open })} {...(onOpenChange && { onOpenChange })}>
      {children && <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
