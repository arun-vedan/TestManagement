import { useMemo } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { Element } from '../../api/automationApi';

// AD-03: steps name elements from the object repository, never raw selectors.
// No free text: an element is created by the recorder, the object repository
// screen, or the editor's New element button beside this picker. A name the repository no longer has stays visible so the
// author can see what to replace; lint flags it.

export interface ElementPickerProps {
    elements: Element[];
    value: string;
    onChange: (name: string) => void;
    label?: string;
    error?: string;
    disabled?: boolean;
}

interface Option { page: string; full: string }

export function ElementPicker({ elements, value, onChange, label = 'Element', error, disabled }: ElementPickerProps): JSX.Element {
    const options = useMemo(() => {
        const list: Option[] = elements
            .map((e) => ({ page: e.page, full: `${e.page}.${e.name}` }))
            .sort((a, b) => a.page.localeCompare(b.page) || a.full.localeCompare(b.full));
        if (value && !list.some((o) => o.full === value)) list.push({ page: 'Not in the object repository', full: value });
        return list;
    }, [elements, value]);

    const selected = options.find((o) => o.full === value) ?? null;

    return (
        <Autocomplete
            size="small"
            disabled={disabled}
            options={options}
            value={selected}
            groupBy={(o) => o.page}
            getOptionLabel={(o) => o.full}
            isOptionEqualToValue={(a, b) => a.full === b.full}
            onChange={(_e, o) => onChange(o ? o.full : '')}
            noOptionsText="No matching element in the object repository"
            sx={{ minWidth: 220, flex: 1 }}
            renderInput={(params) => <TextField {...params} label={label} error={Boolean(error)} helperText={error} />}
        />
    );
}

export default ElementPicker;
