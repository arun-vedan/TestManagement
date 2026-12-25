import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material';
import theme from '../../../Theme/theme';
import { ElementPicker } from '../ElementPicker';
import { Element } from '../../../api/automationApi';

// AD-03: a step names an element from the object repository, picked by name.
const el = (page: string, name: string): Element => ({ elementId: `EL-${page}${name}`, application: 'shop', page, name, locators: [] });
const elements = [el('Login', 'Email'), el('Login', 'SignIn'), el('Home', 'Banner')];

function renderPicker(value = '', onChange = jest.fn()) {
    render(
        <ThemeProvider theme={theme}>
            <ElementPicker elements={elements} value={value} onChange={onChange} label="Element" />
        </ThemeProvider>
    );
    return onChange;
}

describe('ElementPicker', () => {
    it('filters by what is typed and picks Page.Name', () => {
        const onChange = renderPicker();
        const input = screen.getByRole('combobox', { name: 'Element' });
        userEvent.type(input, 'sign');
        const listbox = screen.getByRole('listbox');
        expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual(['Login.SignIn']);
        fireEvent.click(within(listbox).getByRole('option', { name: 'Login.SignIn' }));
        expect(onChange).toHaveBeenCalledWith('Login.SignIn');
    });

    it('groups options by page', () => {
        renderPicker();
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Element' }));
        expect(screen.getByText('Home', { selector: '.MuiAutocomplete-groupLabel' })).toBeInTheDocument();
        expect(screen.getByText('Login', { selector: '.MuiAutocomplete-groupLabel' })).toBeInTheDocument();
    });

    it('still shows a name the repository no longer has', () => {
        renderPicker('Login.Gone');
        expect(screen.getByRole('combobox', { name: 'Element' })).toHaveValue('Login.Gone');
    });

    it('shows the current element', () => {
        renderPicker('Home.Banner');
        expect(screen.getByRole('combobox', { name: 'Element' })).toHaveValue('Home.Banner');
    });
});
