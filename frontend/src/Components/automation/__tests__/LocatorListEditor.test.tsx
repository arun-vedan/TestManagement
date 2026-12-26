import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { LocatorListEditor } from '../LocatorListEditor';
import { Locator } from '../../../api/automationApi';

// OR-02: ranked locators, the first tried first.
function Harness({ initial, onLatest, disabled }: { initial: Locator[]; onLatest?: (l: Locator[]) => void; disabled?: boolean }) {
    const [locators, setLocators] = useState(initial);
    return (
        <LocatorListEditor
            locators={locators}
            disabled={disabled}
            onChange={(next) => {
                setLocators(next);
                onLatest?.(next);
            }}
        />
    );
}

const TWO: Locator[] = [
    { strategy: 'css', value: '#sign-in' },
    { strategy: 'testId', value: 'sign-in' }
];

describe('LocatorListEditor', () => {
    it('shows each locator in rank order', () => {
        render(<Harness initial={TWO} />);
        expect(screen.getByLabelText('Locator 1 value')).toHaveValue('#sign-in');
        expect(screen.getByLabelText('Locator 2 value')).toHaveValue('sign-in');
        expect(screen.getByLabelText('Locator 2 strategy')).toHaveValue('testId');
        expect(screen.getByText(/first one that finds the element is used/i)).toBeInTheDocument();
    });

    it('moves a locator up, so it is tried first', () => {
        const latest = jest.fn();
        render(<Harness initial={TWO} onLatest={latest} />);
        fireEvent.click(screen.getByRole('button', { name: 'Move locator 2 up' }));
        expect(latest).toHaveBeenLastCalledWith([TWO[1], TWO[0]]);
        expect(screen.getByRole('button', { name: 'Move locator 1 up' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move locator 2 down' })).toBeDisabled();
    });

    it('edits the strategy and value, and asks for the accessible name only for a role', () => {
        const latest = jest.fn();
        render(<Harness initial={[{ strategy: 'css', value: '#a' }]} onLatest={latest} />);
        expect(screen.queryByLabelText('Locator 1 accessible name')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Locator 1 strategy'), { target: { value: 'role' } });
        fireEvent.change(screen.getByLabelText('Locator 1 value'), { target: { value: 'button' } });
        fireEvent.change(screen.getByLabelText('Locator 1 accessible name'), { target: { value: 'Sign in' } });
        expect(latest).toHaveBeenLastCalledWith([{ strategy: 'role', value: 'button', name: 'Sign in' }]);
    });

    it('drops the accessible name when the strategy is no longer a role', () => {
        const latest = jest.fn();
        render(<Harness initial={[{ strategy: 'role', value: 'button', name: 'Go' }]} onLatest={latest} />);
        fireEvent.change(screen.getByLabelText('Locator 1 strategy'), { target: { value: 'text' } });
        expect(latest).toHaveBeenLastCalledWith([{ strategy: 'text', value: 'button' }]);
    });

    it('adds and removes locators, up to ten', () => {
        const latest = jest.fn();
        render(<Harness initial={TWO} onLatest={latest} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove locator 1' }));
        expect(latest).toHaveBeenLastCalledWith([TWO[1]]);
        fireEvent.click(screen.getByRole('button', { name: /add locator/i }));
        expect(latest).toHaveBeenLastCalledWith([TWO[1], { strategy: 'testId', value: '' }]);
    });

    it('offers no Add at ten locators', () => {
        render(<Harness initial={Array.from({ length: 10 }, (_v, i) => ({ strategy: 'css', value: `#a${i}` }))} />);
        expect(screen.getByRole('button', { name: /add locator/i })).toBeDisabled();
    });

    it('is read-only when disabled', () => {
        render(<Harness initial={TWO} disabled />);
        expect(screen.getByLabelText('Locator 1 value')).toBeDisabled();
        expect(screen.queryByRole('button', { name: /add locator/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove locator 1' })).not.toBeInTheDocument();
    });
});
