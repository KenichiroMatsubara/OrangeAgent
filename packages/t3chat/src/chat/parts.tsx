/**
 * The parts copied from t3code that a screen beside the chat is made of, so that a button, a menu,
 * or a question looks and behaves the same there as in the chat. Each says what a screen means
 * (`look`, `size`) and leaves how it is drawn to the copy (`src/web/components/ui`).
 *
 * They need none of what the chat runs inside (frame.tsx): no router, no atoms, no conversation.
 */
import './chat.css';

import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { CircleAlertIcon, CircleCheckIcon, XIcon } from 'lucide-react';
import { type MouseEvent, type ReactElement, useRef } from 'react';

import { Alert, AlertAction, AlertDescription } from '~/components/ui/alert';
import { Badge as CopiedBadge } from '~/components/ui/badge';
import { Button as CopiedButton } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Command, CommandDialog, CommandDialogPopup, CommandInput, CommandItem, CommandList, CommandPanel, CommandShortcut } from '~/components/ui/command';
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { Kbd } from '~/components/ui/kbd';
import { Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuSeparator } from '~/components/ui/menu';
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '~/components/ui/select';
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from '~/components/ui/tooltip';
import { I18nProvider } from '~/i18n/I18nProvider';

import { startLanguage } from './language.ts';
import type { AreaProps, AskProps, BadgeProps, BadgeTone, ButtonLook, ButtonProps, ButtonSize, CheckProps, FieldProps, MenuEntry, MenuProps, MenuRow, NoteProps, PartsFrameProps, PickProps, PointMenu, SeekProps } from './parts.types.ts';
import { useCaret } from './caret.ts';
import { InParts, usePopups } from './popups.ts';

const LOOKS = { outline: 'outline', primary: 'default', danger: 'destructive', 'danger-outline': 'destructive-outline', quiet: 'ghost-muted', 'quiet-danger': 'ghost-destructive' } as const satisfies Record<ButtonLook, string>;
const SIZES = { normal: 'sm', small: 'xs', 'icon-large': 'icon', icon: 'icon-xs', 'icon-small': 'icon-micro' } as const satisfies Record<ButtonSize, string>;
const TONES = { plain: 'outline', accent: 'warning', info: 'info', add: 'success', remove: 'error' } as const satisfies Record<BadgeTone, string>;

/** Every button's hint is shown by the one tooltip in the frame: a list may hold hundreds of buttons, and only one is pointed at. */
interface Hint {
  readonly words: string;
  readonly side: 'top' | 'right' | 'bottom' | 'left';
}
const hints = TooltipPrimitive.createHandle<Hint>();

export function PartsFrame({ className, children }: PartsFrameProps): ReactElement {
  startLanguage();
  useCaret();
  const hold = usePopups();
  return (
    <InParts value={true}>
      <TooltipProvider>
        <div className={`t3chat ${className ?? ''}`} lang="ja">
          {children}
          <Tooltip handle={hints}>
            {({ payload }) => <TooltipPopup side={payload?.side ?? 'top'} className="whitespace-pre-line">{payload?.words}</TooltipPopup>}
          </Tooltip>
          <div ref={hold} />
        </div>
      </TooltipProvider>
    </InParts>
  );
}

export function Button({ look = 'outline', size = 'normal', pressed, hint, hintSide = 'top', disabled = false, onClick, ...rest }: ButtonProps): ReactElement {
  // A disabled button hears no pointer, so one with something to say is only marked as disabled, and does nothing.
  const told = disabled && hint !== undefined;
  const state = {
    // A tab says which is chosen by `aria-selected`, and may not say it is pressed.
    ...(pressed === undefined || rest.role !== undefined ? {} : { 'aria-pressed': pressed }),
    ...(pressed ? { 'data-pressed': '' } : {}),
    ...(told ? { 'aria-disabled': true } : { disabled }),
    onClick: told ? (event: MouseEvent<HTMLButtonElement>): void => event.preventDefault() : onClick,
  };
  const button = <CopiedButton variant={LOOKS[look]} size={SIZES[size]} {...rest} {...state} />;
  if (hint === undefined) return button;
  return <TooltipTrigger handle={hints} payload={{ words: hint, side: hintSide }} render={button} />;
}

export function Field({ type = 'text', ...rest }: FieldProps): ReactElement {
  return <Input size="sm" type={type} spellCheck={false} {...rest} />;
}

export function Area({ mono = false, className = '', onChange, onKeyDown, onBlur, value, placeholder, rows = 3, ...rest }: AreaProps): ReactElement {
  return (
    <Input
      font={mono ? 'mono' : 'default'}
      className={`[&>textarea]:block [&>textarea]:h-auto [&>textarea]:resize-y [&>textarea]:px-2.5 [&>textarea]:py-1.5 [&>textarea]:leading-normal ${className}`}
      render={<textarea rows={rows} value={value} placeholder={placeholder} spellCheck={false} aria-label={rest['aria-label']} onChange={onChange} onKeyDown={onKeyDown} onBlur={onBlur} />}
    />
  );
}

export function Check({ checked, onChange, className = '', children }: CheckProps): ReactElement {
  return (
    <label className={`inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-muted-foreground text-xs ${className}`}>
      <Checkbox checked={checked} onCheckedChange={(next) => onChange(next)} />
      <span className="truncate">{children}</span>
    </label>
  );
}

export function Pick({ value, options, onChange, ...rest }: PickProps): ReactElement {
  return (
    <Select items={options} value={value} onValueChange={(next) => { if (next !== null) onChange(next); }}>
      <SelectTrigger size="sm" aria-label={rest['aria-label']}><SelectValue /></SelectTrigger>
      <SelectPopup>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectPopup>
    </Select>
  );
}

export function Badge({ tone = 'plain', title, className, onPress, children }: BadgeProps): ReactElement {
  const press = onPress === undefined ? {} : {
    // A badge is often on a row that is pressed for something else.
    render: <button type="button" onClick={(event) => { event.stopPropagation(); onPress(); }} />,
  };
  return <CopiedBadge variant={TONES[tone]} title={title} className={className} {...press}>{children}</CopiedBadge>;
}

export function Key({ children }: { readonly children: React.ReactNode }): ReactElement {
  return <Kbd>{children}</Kbd>;
}

const isRow = (entry: MenuEntry): entry is MenuRow => entry !== 'separator' && !('heading' in entry);

/** What makes room for a mark. The copy styles by whether the attribute is there, so `false` would make room as well. */
const roomFor = (marks: boolean): { readonly inset?: true } => (marks ? { inset: true } : {});

/** A point of the window, as what a popup is placed beside. */
const pointOf = ({ x, y }: PointMenu): { readonly getBoundingClientRect: () => DOMRect } => ({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) });

function Row({ row, marks, onChoose }: { readonly row: MenuRow; readonly marks: boolean; readonly onChoose: (row: MenuRow) => void }): ReactElement {
  const shared = { disabled: row.disabled ?? false, closeOnClick: false, onClick: () => onChoose(row) };
  const words = (
    <>
      <MenuItemLabel>{row.label}</MenuItemLabel>
      {row.hint ? <MenuItemDetail>{row.hint}</MenuItemDetail> : null}
    </>
  );
  // Where one row can be marked, every row leaves room for the mark, and a screen reader is told which are.
  if (marks && row.checked !== undefined) return <MenuCheckboxItem checked={row.checked} {...shared}><span className="flex items-center">{words}</span></MenuCheckboxItem>;
  return <MenuItem {...roomFor(marks)} variant={row.danger ? 'destructive' : 'default'} {...shared}>{words}</MenuItem>;
}

export function MenuAt({ menu, onClose }: MenuProps): ReactElement | null {
  const chosen = useRef(false);
  if (menu === null) return null;
  const marks = menu.entries.some((entry) => isRow(entry) && entry.checked !== undefined);
  const choose = (row: MenuRow): void => {
    chosen.current = true;
    // Closed first: what the row does may open another menu, or a question.
    onClose();
    row.onSelect();
  };
  return (
    <Menu open modal onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* Left without a choice, the keyboard goes back to where it was; after one, it is for what the row opened. */}
      <MenuPopup anchor={pointOf(menu)} align={menu.alignRight ? 'end' : 'start'} sideOffset={0} finalFocus={() => !chosen.current}>
        {menu.entries.map((entry, index) => {
          if (entry === 'separator') return <MenuSeparator key={index} />;
          if (!isRow(entry)) return <MenuGroup key={index}><MenuGroupLabel {...roomFor(marks)}>{entry.heading}</MenuGroupLabel></MenuGroup>;
          return <Row key={index} row={entry} marks={marks} onChoose={choose} />;
        })}
      </MenuPopup>
    </Menu>
  );
}

export function Ask({ open, title, body, children, actions, focus, onSubmit, onClose }: AskProps): ReactElement {
  return (
    // The copied dialog reads the translations. Only it is inside them: when they arrive, what is around it is not drawn anew.
    <I18nProvider>
      <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogPopup className="max-w-md" showCloseButton={false} bottomStickOnMobile={false} initialFocus={focus}>
          <form className="contents" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
            <DialogHeader>
              <DialogTitle className="text-base">{title}</DialogTitle>
              {body ? <DialogDescription className="select-text whitespace-pre-wrap">{body}</DialogDescription> : null}
            </DialogHeader>
            {children ? <DialogPanel>{children}</DialogPanel> : null}
            <DialogFooter className="flex-wrap">{actions}</DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </I18nProvider>
  );
}

export function Seek({ label, placeholder, query, onQuery, found, none, onClose }: SeekProps): ReactElement {
  return (
    <CommandDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <CommandDialogPopup aria-label={label}>
        {/* What is found is narrowed and ordered by the screen, so nothing is filtered again here; only typing changes the words. */}
        <Command items={found} mode="none" value={query} onValueChange={(next, details) => { if (details.reason !== 'item-press') onQuery(next); }}>
          <CommandInput placeholder={placeholder} aria-label={label} spellCheck={false} />
          <CommandPanel>
            <CommandList>
              {found.map((row) => (
                <CommandItem key={row.key} value={row.key} className="gap-2" onClick={() => { onClose(); row.choose(); }}>
                  {row.icon}
                  <span className="min-w-0 truncate">{row.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">{row.dim}</span>
                  {row.hint ? <CommandShortcut className="tracking-normal">{row.hint}</CommandShortcut> : null}
                </CommandItem>
              ))}
            </CommandList>
            {found.length === 0 ? <p className="px-4 pt-1 pb-4 text-muted-foreground text-sm">{none}</p> : null}
          </CommandPanel>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}

export function Note({ kind, onClose, children }: NoteProps): ReactElement {
  return (
    <Alert surface="glass" variant={kind === 'error' ? 'error' : 'success'} controlAlignment="first-line" role={kind === 'error' ? 'alert' : 'status'} className="pointer-events-auto shadow-lg">
      {kind === 'error' ? <CircleAlertIcon /> : <CircleCheckIcon />}
      <AlertDescription className="max-h-[30vh] select-text overflow-auto whitespace-pre-wrap break-words">{children}</AlertDescription>
      <AlertAction><Button look="quiet" size="icon-small" aria-label="閉じる" onClick={onClose}><XIcon /></Button></AlertAction>
    </Alert>
  );
}
