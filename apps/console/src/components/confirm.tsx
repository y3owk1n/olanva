import type { ReactElement, ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

// Asks before a destructive action. The trigger is the button the user pressed. A control with a
// state of its own, such as a switch, opens it by open instead. instead: a milder step, offered beside it.
export function Confirm({
  title,
  description,
  action,
  onConfirm,
  children,
  open,
  onOpenChange,
  instead,
}: {
  title: string;
  description?: ReactNode;
  action: string;
  onConfirm: () => void;
  instead?: { label: string; onClick: () => void };
  children?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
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
          {instead && (
            <AlertDialogAction variant="outline" onClick={instead.onClick}>
              {instead.label}
            </AlertDialogAction>
          )}
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
