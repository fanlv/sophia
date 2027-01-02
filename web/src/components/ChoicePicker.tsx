import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { useIsMobile } from '../hooks/useIsMobile';

export interface ChoicePickerProps {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  emptyLabel?: string;
  valueLabel?: string;
}

export interface ChoiceOption {
  value: string;
  label: string;
  title?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  description?: string;
  descriptionNode?: ReactNode;
  inlineDescription?: boolean;
  spanFull?: boolean;
  disabled?: boolean;
  action?: { label: string; pressed: boolean; icon: ReactNode; run: () => void };
}

export interface ChoiceGroup {
  id: string;
  label?: string;
  count?: number;
  layout?: 'list' | 'compact-grid';
  options: ChoiceOption[];
}

export function ChoicePicker({
  id, label, value, onChange, disabled, options = [], groups, emptyLabel, valueLabel, valueTitle, leading, trailing,
  className, preferBelow = false, mobileTitle, iconGrid = false, menuHeader, menuStatus, menuFooter,
  dismissOnSelection = true, optionsLocked = false, closeLabel, activeSectionId, onOpen,
}: ChoicePickerProps & {
  options?: ChoiceOption[];
  groups?: ChoiceGroup[];
  leading?: ReactNode;
  trailing?: ReactNode;
  valueTitle?: string;
  className?: string;
  preferBelow?: boolean;
  mobileTitle?: string;
  iconGrid?: boolean;
  menuHeader?: ReactNode;
  menuStatus?: ReactNode;
  menuFooter?: ReactNode;
  dismissOnSelection?: boolean;
  optionsLocked?: boolean;
  closeLabel?: string;
  activeSectionId?: string;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choices = groups?.flatMap(group => group.options) ?? options;
  const sectionId = activeSectionId ?? groups?.at(-1)?.id;
  const selected = choices.find(item => item.value === value);
  const defaults: ChoiceOption[] = emptyLabel !== undefined ? [{ value: '', label: emptyLabel }] : [];
  if (defaults.length && value && !selected) defaults.push({ value, label: valueLabel || value });
  const canChoose = !disabled && (choices.some(option => !option.disabled) || defaults.length > 0 || !!menuHeader);
  if (open && !canChoose) setOpen(false);
  const isOpen = open && canChoose;
  const isMobile = useIsMobile();
  const menuId = useId();
  const valueId = useId();
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const focusMenuOnOpen = useRef(false);
  const displayValue = valueLabel || selected?.label || value || emptyLabel || label;

  const closeAndFocus = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!isOpen) return;
    const picker = pickerRef.current;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    const formField = trigger?.closest('.form-picker-field');
    const anchorBelow = preferBelow || !!formField;
    const dialog = anchorBelow ? trigger?.closest('dialog, [role="dialog"]') : null;

    const positionMenu = () => {
      if (!trigger || !menu || isMobile) return;
      // Fixed positioning lets the same menu open inside scrollable dialogs.
      const { left, top, bottom, width } = trigger.getBoundingClientRect();
      const menuStyle = getComputedStyle(menu);
      const gap = Number.parseFloat(menuStyle.getPropertyValue('--menu-gap')) || 4;
      const maxHeight = Number.parseFloat(menuStyle.getPropertyValue('--picker-menu-max-height')) || 320;
      const viewportMargin = 12;
      const dialogBounds = dialog?.getBoundingClientRect();
      const above = top - (dialogBounds?.top ?? 0) - gap - viewportMargin;
      const below = (dialogBounds?.bottom ?? window.innerHeight) - bottom - gap - viewportMargin;
      if (anchorBelow) {
        const minWidth = Number.parseFloat(menuStyle.getPropertyValue('--picker-menu-min-width')) || 0;
        menu.style.width = `${Math.min(Math.max(width, minWidth), window.innerWidth - viewportMargin * 2)}px`;
      }
      const optionsList = optionsRef.current;
      const hiddenOptionsHeight = optionsList ? optionsList.scrollHeight - optionsList.clientHeight : 0;
      const menuHeight = Math.min(maxHeight, menu.scrollHeight + hiddenOptionsHeight);
      const openAbove = anchorBelow ? below < menuHeight && above > below : above >= menuHeight || above >= below;
      menu.style.left = `${Math.max(viewportMargin, Math.min(left, window.innerWidth - menu.offsetWidth - viewportMargin))}px`;
      menu.style.top = openAbove ? 'auto' : `${bottom + gap}px`;
      menu.style.bottom = openAbove ? `${window.innerHeight - top + gap}px` : 'auto';
      menu.style.maxHeight = `${Math.max(0, Math.min(maxHeight, openAbove ? above : below))}px`;
    };

    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !picker?.contains(event.target)) setOpen(false);
    };
    const handleScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || !trigger || !target.contains(trigger)) return;
      if (anchorBelow && target instanceof Element) {
        const bounds = target.getBoundingClientRect();
        const anchor = trigger.getBoundingClientRect();
        if (anchor.bottom > bounds.top && anchor.top < bounds.bottom) {
          positionMenu();
          return;
        }
      }
      setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger?.focus({ preventScroll: true });
    };

    positionMenu();
    if (focusMenuOnOpen.current) {
      focusMenuOnOpen.current = false;
      const active = menu?.querySelector<HTMLButtonElement>('.model-dropdown-item:not(:disabled)[aria-pressed="true"]');
      (active ?? menu?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
    }
    window.addEventListener('resize', positionMenu);
    document.addEventListener('pointerdown', dismissOutside);
    if (!isMobile) document.addEventListener('scroll', handleScroll, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      window.removeEventListener('resize', positionMenu);
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [isOpen, isMobile, preferBelow, choices.length, className, sectionId]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const optionsEl = optionsRef.current;
    if (!optionsEl) return;
    const activeItem = optionsEl.querySelector<HTMLElement>('.model-dropdown-item[aria-pressed="true"]');
    if (!activeItem) return;
    const elRect = optionsEl.getBoundingClientRect();
    const itemRect = activeItem.getBoundingClientRect();
    if (itemRect.top < elRect.top + 8 || itemRect.bottom > elRect.bottom - 8) {
      const targetTop = optionsEl.scrollTop + (itemRect.top - elRect.top) - (optionsEl.clientHeight - itemRect.height) / 2;
      optionsEl.scrollTop = Math.max(0, targetTop);
    }
  }, [isOpen, sectionId]);

  const moveOptionFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && !(iconGrid && horizontal)) return;
    if (!(event.target instanceof Element) || !event.target.closest('.model-dropdown-item')) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-dropdown-item:not(:disabled)'));
    const index = items.findIndex(item => item === event.target);
    const last = items.length - 1;
    const grid = iconGrid && !horizontal && event.currentTarget.querySelector('.choice-picker-icon-options');
    const step = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1;
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      case 'ArrowLeft':
      case 'ArrowUp': next = index - step; break;
      default: next = index + step;
    }
    if (!grid && (next < 0 || next > last)) next = next < 0 ? last : 0;
    event.preventDefault();
    items[next]?.focus();
  };

  const renderOption = (option: ChoiceOption, groupId?: string, index?: number) => {
    const active = value === option.value;
    const hasDescription = Boolean(option.descriptionNode ?? option.description);
    const descriptionId = groupId && hasDescription ? `${menuId}-${groupId}-${index}` : undefined;
    const check = (
      <span className="choice-picker-check" aria-hidden="true">
        {active && <Check className="model-dropdown-check" size={14} />}
      </span>
    );
    const button = (
      <button
        key={option.value}
        type="button"
        className={`model-dropdown-item${active ? ' active' : ''}${option.disabled ? ' disabled' : ''}`}
        title={option.title}
        aria-label={iconGrid || groupId ? option.label : undefined}
        aria-describedby={descriptionId}
        aria-pressed={active}
        aria-disabled={optionsLocked || undefined}
        disabled={option.disabled}
        onClick={() => {
          if (optionsLocked) return;
          onChange(option.value);
          if (dismissOnSelection) closeAndFocus();
        }}
      >
        {option.leading}
        {!iconGrid && <span className={`model-dropdown-info${option.inlineDescription ? ' model-dropdown-info--inline' : ''}`}>
          <span className="model-dropdown-name">{option.label}</span>
          {hasDescription && (
            <span className="model-dropdown-provider" id={descriptionId}>
              {option.descriptionNode ?? option.description}
            </span>
          )}
        </span>}
        {option.trailing}
        {check}
      </button>
    );
    return groupId ? (
      <div key={option.value} className={`choice-picker-option-row${option.spanFull ? ' choice-picker-option-row--span-full' : ''}`}>
        {button}
        {option.action && (
          <button type="button" className="choice-picker-row-action" aria-label={option.action.label}
            aria-pressed={option.action.pressed} disabled={option.disabled || optionsLocked} onClick={option.action.run}>
            {option.action.icon}
          </button>
        )}
      </div>
    ) : button;
  };

  const items = isOpen && (groups ? groups.map(group => (
    <section
      key={group.id}
      className={`choice-picker-group${group.layout === 'compact-grid' ? ' choice-picker-group--compact-grid' : ''}`}
      aria-label={group.label}
    >
      {group.label && (
        <h3 className="choice-picker-group-title">
          <span>{group.label}</span>
          {group.count !== undefined && (
            <span className="choice-picker-group-count" aria-hidden="true">{group.count}</span>
          )}
        </h3>
      )}
      <div className="choice-picker-group-items">
        {group.options.map((option, index) => renderOption(option, group.id, index))}
      </div>
    </section>
  )) : [...defaults, ...options].map(option => renderOption(option)));
  const sheetTitle = isMobile ? mobileTitle : undefined;
  const menuItems = <>
    {closeLabel ? (
      <div className="choice-picker-panel-heading">
        <h2 className="choice-picker-sheet-title">{sheetTitle ?? label}</h2>
        <button type="button" className="choice-picker-close" aria-label={closeLabel} title={closeLabel} onClick={closeAndFocus}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    ) : sheetTitle && <h2 className="choice-picker-sheet-title">{sheetTitle}</h2>}
    {menuHeader}
    <div className="choice-picker-options" key={sectionId} ref={groups ? optionsRef : undefined}>
      {menuStatus}
      {iconGrid ? <div className="choice-picker-icon-options">{items}</div> : items}
    </div>
    {menuFooter}
  </>;

  return (
    <div
      className={['chat-model-selector', iconGrid && 'choice-picker-icon-grid', className].filter(Boolean).join(' ')}
      ref={pickerRef}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    >
      <button
        id={id}
        ref={triggerRef}
        type="button"
        className="model-tag"
        title={valueTitle ?? valueLabel}
        aria-label={label}
        aria-describedby={valueId}
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        data-placeholder={(!value && emptyLabel !== undefined) || undefined}
        disabled={!canChoose}
        onClick={event => {
          focusMenuOnOpen.current = event.detail === 0;
          if (!isOpen) onOpen?.();
          setOpen(!isOpen);
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (isOpen) {
            menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
          } else {
            focusMenuOnOpen.current = true;
            onOpen?.();
            setOpen(true);
          }
        }}
      >
        {leading}
        <span id={valueId} className="choice-picker-value" hidden={iconGrid}><span className="choice-picker-name">{displayValue}</span>{trailing}</span>
        <span className="dropdown-chevron" aria-hidden="true" />
      </button>
      {isOpen && (isMobile ? (
        <div className="mobile-dropdown-overlay" onClick={event => { if (event.target === event.currentTarget) closeAndFocus(); }}>
          <div className="mobile-dropdown-sheet" ref={menuRef} id={menuId} role="group" aria-label={label} onKeyDown={moveOptionFocus}>
            {menuItems}
          </div>
        </div>
      ) : (
        <div className="model-dropdown configuration-picker-menu" ref={menuRef} id={menuId} role="group" aria-label={label} onKeyDown={moveOptionFocus}>{menuItems}</div>
      ))}
    </div>
  );
}
