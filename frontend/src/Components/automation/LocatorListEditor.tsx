import { Box, Button, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import AddIcon from '@mui/icons-material/Add';
import { Locator } from '../../api/automationApi';
import { LOCATOR_STRATEGIES, MAX_LOCATORS } from '../../automation/elements';

// OR-02: an element's locators in rank order. Playback tries the first one,
// then the next, so order matters and the user can change it.

export interface LocatorListEditorProps {
    locators: Locator[];
    onChange: (locators: Locator[]) => void;
    disabled?: boolean;
    error?: string;
}

const clean = (l: Locator): Locator => (l.strategy === 'role' && l.name ? { strategy: l.strategy, value: l.value, name: l.name } : { strategy: l.strategy, value: l.value });

export function LocatorListEditor({ locators, onChange, disabled, error }: LocatorListEditorProps): JSX.Element {
    const set = (i: number, patch: Partial<Locator>) => onChange(locators.map((l, j) => (j === i ? clean({ ...l, ...patch }) : l)));
    const move = (i: number, by: number) => {
        const next = [...locators];
        [next[i], next[i + by]] = [next[i + by], next[i]];
        onChange(next);
    };
    const remove = (i: number) => onChange(locators.filter((_l, j) => j !== i));

    return (
        <Box>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Locators are tried in this order; the first one that finds the element is used.
            </Typography>
            <Stack spacing={1}>
                {locators.map((l, i) => {
                    const n = i + 1;
                    return (
                        <Stack key={i} direction="row" spacing={1} alignItems="center">
                            <Typography variant="body2" sx={{ width: 20, textAlign: 'right' }} aria-hidden>
                                {n}.
                            </Typography>
                            <TextField
                                select
                                size="small"
                                label="Strategy"
                                value={l.strategy}
                                disabled={disabled}
                                onChange={(e) => set(i, { strategy: e.target.value })}
                                SelectProps={{ native: true }}
                                inputProps={{ 'aria-label': `Locator ${n} strategy` }}
                                sx={{ width: 160 }}
                            >
                                {LOCATOR_STRATEGIES.map((s) => (
                                    <option key={s.value} value={s.value}>
                                        {s.label}
                                    </option>
                                ))}
                            </TextField>
                            <TextField
                                size="small"
                                label={l.strategy === 'role' ? 'Role' : 'Value'}
                                value={l.value}
                                disabled={disabled}
                                placeholder={LOCATOR_STRATEGIES.find((s) => s.value === l.strategy)?.hint}
                                onChange={(e) => set(i, { value: e.target.value })}
                                inputProps={{ 'aria-label': `Locator ${n} value` }}
                                sx={{ flex: 2 }}
                            />
                            {l.strategy === 'role' ? (
                                <TextField
                                    size="small"
                                    label="Accessible name"
                                    value={l.name ?? ''}
                                    disabled={disabled}
                                    onChange={(e) => set(i, { name: e.target.value })}
                                    inputProps={{ 'aria-label': `Locator ${n} accessible name` }}
                                    sx={{ flex: 1 }}
                                />
                            ) : null}
                            {disabled ? null : (
                                <>
                                    <Tooltip title="Try earlier">
                                        <span>
                                            <IconButton size="small" aria-label={`Move locator ${n} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                                                <ArrowUpwardIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                    <Tooltip title="Try later">
                                        <span>
                                            <IconButton size="small" aria-label={`Move locator ${n} down`} disabled={i === locators.length - 1} onClick={() => move(i, 1)}>
                                                <ArrowDownwardIcon fontSize="small" />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                    <IconButton size="small" aria-label={`Remove locator ${n}`} onClick={() => remove(i)}>
                                        <DeleteOutlineIcon fontSize="small" />
                                    </IconButton>
                                </>
                            )}
                        </Stack>
                    );
                })}
            </Stack>
            {error ? (
                <Typography variant="body2" color="error" sx={{ mt: 1 }}>
                    {error}
                </Typography>
            ) : null}
            {disabled ? null : (
                <Button
                    size="small"
                    startIcon={<AddIcon />}
                    sx={{ mt: 1 }}
                    disabled={locators.length >= MAX_LOCATORS}
                    onClick={() => onChange([...locators, { strategy: 'testId', value: '' }])}
                >
                    Add locator
                </Button>
            )}
        </Box>
    );
}

export default LocatorListEditor;
