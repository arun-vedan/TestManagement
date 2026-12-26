import { useRef, useState } from 'react';
import { IconButton, InputAdornment, ListSubheader, Menu, MenuItem, TextField, Tooltip } from '@mui/material';
import DataObjectIcon from '@mui/icons-material/DataObject';
import { ElementPicker } from './ElementPicker';
import { Element, GroupSummary } from '../../api/automationApi';
import { PRESS_KEYS, PressKey, Step, WAIT_STATES, WaitState } from '../../automation/spec';

// The typed fields of one editable step (AD-02), including the Phase 1 rows:
// value/attribute/count checks, page URL and title (AD-06), waits (AD-07),
// capture (AD-04) and step groups (AD-05). Value fields carry an "Insert
// value" menu (AD-04) listing the references that make sense at that step.

export interface InsertOption {
    group: 'Data' | 'Environment' | 'Secret' | 'Variable' | 'Parameter';
    name: string;
    reference: string;
}

/** A text field whose value may hold ${...} references, with a menu to insert one at the cursor. */
export function ValueField({
    label,
    value,
    onChange,
    options,
    flex = 1,
    placeholder
}: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    options: InsertOption[];
    flex?: number;
    placeholder?: string;
}): JSX.Element {
    const input = useRef<HTMLInputElement | null>(null);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const insert = (reference: string) => {
        const el = input.current;
        const at = el && el.selectionStart !== null ? el.selectionStart : value.length;
        const end = el && el.selectionEnd !== null ? el.selectionEnd : value.length;
        onChange(value.slice(0, at) + reference + value.slice(end));
        setAnchor(null);
    };
    const groups = Array.from(new Set(options.map((o) => o.group)));
    return (
        <>
            <TextField
                size="small"
                label={label}
                value={value}
                placeholder={placeholder}
                inputRef={input}
                onChange={(e) => onChange(e.target.value)}
                sx={{ flex, minWidth: 140 }}
                InputProps={{
                    endAdornment:
                        options.length > 0 ? (
                            <InputAdornment position="end">
                                <Tooltip title="Insert a value: data, environment, secret or variable">
                                    <IconButton size="small" edge="end" aria-label={`Insert value into ${label}`} onClick={(e) => setAnchor(e.currentTarget)}>
                                        <DataObjectIcon fontSize="small" />
                                    </IconButton>
                                </Tooltip>
                            </InputAdornment>
                        ) : undefined
                }}
            />
            <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
                {groups.flatMap((g) => [
                    <ListSubheader key={`h-${g}`}>{g}</ListSubheader>,
                    ...options
                        .filter((o) => o.group === g)
                        .map((o) => (
                            <MenuItem key={`${g}-${o.name}`} onClick={() => insert(o.reference)} aria-label={`${g}: ${o.name}`}>
                                {o.name}
                            </MenuItem>
                        ))
                ])}
            </Menu>
        </>
    );
}

type ExpectCheck = 'visible' | 'contains' | 'value' | 'attribute' | 'count';
const CHECK_LABELS: Record<ExpectCheck, string> = {
    visible: 'is visible',
    contains: 'contains',
    value: 'has the value',
    attribute: 'has the attribute',
    count: 'matches how many'
};

function checkOf(e: NonNullable<Extract<Step, { expect: unknown }>['expect']>): ExpectCheck {
    if (e.value !== undefined) return 'value';
    if (e.attribute) return 'attribute';
    if (e.count !== undefined) return 'count';
    return e.contains !== undefined ? 'contains' : 'visible';
}

const numberOr = (raw: string): number | undefined => (raw.trim() === '' ? undefined : Number(raw));

export interface StepFieldsProps {
    step: Step;
    elements: Element[];
    onChange: (s: Step) => void;
    options: InsertOption[];
    groups: GroupSummary[];
}

export function StepFields({ step, elements, onChange, options, groups }: StepFieldsProps): JSX.Element | null {
    const picker = (element: string, set: (name: string) => Step) => <ElementPicker elements={elements} value={element} onChange={(name) => onChange(set(name))} />;
    const value = (label: string, v: string, set: (v: string) => Step, flex?: number) => <ValueField label={label} value={v} onChange={(x) => onChange(set(x))} options={options} flex={flex} />;

    if ('open' in step) return value('URL', step.open.url, (url) => ({ open: { url } }));
    if ('click' in step) return picker(step.click.element, (element) => ({ click: { element } }));
    if ('fill' in step) {
        return (
            <>
                {picker(step.fill.element, (element) => ({ fill: { ...step.fill, element } }))}
                {value('Value', step.fill.value, (v) => ({ fill: { ...step.fill, value: v } }))}
            </>
        );
    }
    if ('select' in step) {
        return (
            <>
                {picker(step.select.element, (element) => ({ select: { ...step.select, element } }))}
                {value('Option', step.select.option, (option) => ({ select: { ...step.select, option } }))}
            </>
        );
    }
    if ('press' in step) {
        return (
            <>
                {picker(step.press.element, (element) => ({ press: { ...step.press, element } }))}
                <TextField select size="small" label="Key" value={step.press.key} onChange={(e) => onChange({ press: { ...step.press, key: e.target.value as PressKey } })} sx={{ minWidth: 110 }}>
                    {PRESS_KEYS.map((k) => (
                        <MenuItem key={k} value={k}>
                            {k}
                        </MenuItem>
                    ))}
                </TextField>
            </>
        );
    }
    if ('expect' in step) {
        const e = step.expect;
        const element = e.element;
        const check = checkOf(e);
        const withCheck = (c: ExpectCheck): Step => {
            switch (c) {
                case 'visible':
                    return { expect: { element, visible: true } };
                case 'contains':
                    return { expect: { element, contains: '' } };
                case 'value':
                    return { expect: { element, value: '' } };
                case 'attribute':
                    return { expect: { element, attribute: { name: '', equals: '' } } };
                case 'count':
                    return { expect: { element, count: 1 } };
            }
        };
        return (
            <>
                {picker(element, (name) => ({ expect: { ...e, element: name } }))}
                <TextField select size="small" label="Check" value={check} onChange={(ev) => onChange(withCheck(ev.target.value as ExpectCheck))} sx={{ minWidth: 160 }}>
                    {(Object.keys(CHECK_LABELS) as ExpectCheck[]).map((c) => (
                        <MenuItem key={c} value={c}>
                            {CHECK_LABELS[c]}
                        </MenuItem>
                    ))}
                </TextField>
                {check === 'contains' ? value('Text', e.contains ?? '', (t) => ({ expect: { element, contains: t } })) : null}
                {check === 'value' ? value('Value', e.value ?? '', (t) => ({ expect: { element, value: t } })) : null}
                {check === 'attribute' ? (
                    <>
                        <TextField size="small" label="Attribute" value={e.attribute?.name ?? ''} onChange={(ev) => onChange({ expect: { element, attribute: { name: ev.target.value, equals: e.attribute?.equals ?? '' } } })} sx={{ width: 140 }} />
                        {value('Equals', e.attribute?.equals ?? '', (t) => ({ expect: { element, attribute: { name: e.attribute?.name ?? '', equals: t } } }))}
                    </>
                ) : null}
                {check === 'count' ? (
                    <TextField
                        size="small"
                        type="number"
                        label="Count"
                        value={e.count ?? 0}
                        inputProps={{ min: 0, step: 1 }}
                        onChange={(ev) => onChange({ expect: { element, count: Math.max(0, Math.trunc(Number(ev.target.value) || 0)) } })}
                        sx={{ width: 100 }}
                    />
                ) : null}
            </>
        );
    }
    if ('expectUrl' in step || 'expectTitle' in step) {
        const isUrl = 'expectUrl' in step;
        const b = isUrl ? step.expectUrl : step.expectTitle;
        const mode = b.equals !== undefined ? 'equals' : 'contains';
        const make = (m: 'equals' | 'contains', t: string): Step => (isUrl ? { expectUrl: { [m]: t } } : { expectTitle: { [m]: t } });
        const text = (mode === 'equals' ? b.equals : b.contains) ?? '';
        return (
            <>
                <TextField select size="small" label="Match" value={mode} onChange={(ev) => onChange(make(ev.target.value as 'equals' | 'contains', text))} sx={{ minWidth: 120 }}>
                    <MenuItem value="contains">contains</MenuItem>
                    <MenuItem value="equals">is exactly</MenuItem>
                </TextField>
                {value('Text', text, (t) => make(mode, t))}
            </>
        );
    }
    if ('capture' in step) {
        const c = step.capture;
        return (
            <>
                {picker(c.element, (element) => ({ capture: { ...c, element } }))}
                <TextField size="small" label="Save as" value={c.as} onChange={(ev) => onChange({ capture: { ...c, as: ev.target.value } })} helperText={c.as ? `use it as \${vars.${c.as}}` : undefined} sx={{ width: 160 }} />
                <TextField
                    size="small"
                    label="Attribute (optional)"
                    value={c.attribute ?? ''}
                    onChange={(ev) => {
                        const { attribute: _a, ...rest } = c;
                        void _a;
                        onChange({ capture: ev.target.value ? { ...rest, attribute: ev.target.value } : rest });
                    }}
                    sx={{ width: 170 }}
                />
            </>
        );
    }
    if ('wait' in step) {
        const w = step.wait;
        const forSeconds = w.seconds !== undefined;
        return (
            <>
                <TextField
                    select
                    size="small"
                    label="Wait for"
                    value={forSeconds ? 'seconds' : 'element'}
                    onChange={(ev) => onChange(ev.target.value === 'seconds' ? { wait: { seconds: 1 } } : { wait: { element: '', until: 'visible' } })}
                    sx={{ minWidth: 170 }}
                >
                    <MenuItem value="element">an element</MenuItem>
                    <MenuItem value="seconds">a number of seconds</MenuItem>
                </TextField>
                {forSeconds ? (
                    <TextField size="small" type="number" label="Seconds" value={w.seconds} inputProps={{ min: 0.1, max: 60, step: 0.5 }} onChange={(ev) => onChange({ wait: { seconds: Math.min(60, Math.max(0.1, Number(ev.target.value) || 0.1)) } })} sx={{ width: 110 }} />
                ) : (
                    <>
                        {picker(w.element ?? '', (element) => ({ wait: { ...w, element } }))}
                        <TextField select size="small" label="Until" value={w.until ?? 'visible'} onChange={(ev) => onChange({ wait: { ...w, until: ev.target.value as WaitState } })} sx={{ minWidth: 130 }}>
                            {WAIT_STATES.map((s) => (
                                <MenuItem key={s} value={s}>
                                    is {s}
                                </MenuItem>
                            ))}
                        </TextField>
                        <TextField
                            size="small"
                            type="number"
                            label="Up to (s)"
                            value={w.timeoutSeconds ?? ''}
                            inputProps={{ min: 1, max: 300 }}
                            onChange={(ev) => {
                                const t = numberOr(ev.target.value);
                                const { timeoutSeconds: _t, ...rest } = w;
                                void _t;
                                onChange({ wait: t === undefined ? rest : { ...rest, timeoutSeconds: t } });
                            }}
                            sx={{ width: 110 }}
                        />
                    </>
                )}
            </>
        );
    }
    if ('useGroup' in step) {
        const g = step.useGroup;
        const chosen = groups.find((x) => x.sharedStepId === g.group);
        const params = chosen ? chosen.params : (g.with ?? []).map((w) => w.name);
        const valueOf = (name: string) => (g.with ?? []).find((w) => w.name === name)?.value ?? '';
        const setParam = (name: string, v: string): Step => ({ useGroup: { group: g.group, with: params.map((p) => ({ name: p, value: p === name ? v : valueOf(p) })) } });
        return (
            <>
                <TextField
                    select
                    size="small"
                    label="Group"
                    value={g.group}
                    onChange={(ev) => {
                        const next = groups.find((x) => x.sharedStepId === ev.target.value);
                        const w = (next?.params ?? []).map((p) => ({ name: p, value: '' }));
                        onChange({ useGroup: w.length > 0 ? { group: ev.target.value, with: w } : { group: ev.target.value } });
                    }}
                    sx={{ minWidth: 220 }}
                >
                    {g.group && !chosen ? <MenuItem value={g.group}>{g.group} (no automated steps)</MenuItem> : null}
                    {groups.map((x) => (
                        <MenuItem key={x.sharedStepId} value={x.sharedStepId}>
                            {x.title ?? x.sharedStepId} ({x.sharedStepId})
                        </MenuItem>
                    ))}
                </TextField>
                {params.map((p) => (
                    <ValueField key={p} label={p} value={valueOf(p)} onChange={(v) => onChange(setParam(p, v))} options={options} />
                ))}
            </>
        );
    }
    return null;
}

export default StepFields;
