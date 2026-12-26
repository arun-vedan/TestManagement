import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ElementFormDialog } from '../ElementFormDialog';
import { createElement } from '../../../api/automationApi';

// OR-01/OR-02: creating an element by hand, from the object repository screen
// or from the step editor's picker.
jest.mock('../../../api/automationApi', () => ({ ...jest.requireActual('../../../api/automationApi'), createElement: jest.fn() }));
const mockCreate = createElement as jest.Mock;

const KNOWN = [
    { elementId: 'EL-1', application: 'shop', page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] },
    { elementId: 'EL-2', application: 'admin', page: 'Home', name: 'Menu', locators: [{ strategy: 'css', value: '#m' }] }
];

function renderDialog(props: Partial<React.ComponentProps<typeof ElementFormDialog>> = {}) {
    const onCreated = jest.fn();
    const onClose = jest.fn();
    render(<ElementFormDialog open elements={KNOWN} onCreated={onCreated} onClose={onClose} {...props} />);
    return { onCreated, onClose };
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => jest.clearAllMocks());

describe('ElementFormDialog', () => {
    it('creates an element with its locators and hands it back', async () => {
        mockCreate.mockResolvedValueOnce({ elementId: 'EL-9', application: 'shop', page: 'Cart', name: 'Checkout', locators: [{ strategy: 'testId', value: 'checkout' }] });
        const { onCreated } = renderDialog();
        type('Application', 'shop');
        type('Page', 'Cart');
        type('Name', 'Checkout');
        type('Locator 1 value', 'checkout');
        fireEvent.click(screen.getByRole('button', { name: 'Create element' }));
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ elementId: 'EL-9' })));
        expect(mockCreate).toHaveBeenCalledWith({ application: 'shop', page: 'Cart', name: 'Checkout', locators: [{ strategy: 'testId', value: 'checkout' }] });
    });

    it('starts on the given application and keeps it fixed', () => {
        renderDialog({ application: 'shop' });
        expect(screen.getByLabelText('Application')).toHaveValue('shop');
        expect(screen.getByLabelText('Application')).toBeDisabled();
    });

    it('checks the form before sending and says what is wrong', async () => {
        renderDialog();
        type('Application', 'shop');
        type('Page', 'Cart page');
        fireEvent.click(screen.getByRole('button', { name: 'Create element' }));
        expect(await screen.findByText(/The page must start with a letter/)).toBeInTheDocument();
        expect(screen.getByText(/The name must start with a letter/)).toBeInTheDocument();
        expect(screen.getByText(/Locator 1 needs a value/)).toBeInTheDocument();
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it("shows the server's message, such as a duplicate", async () => {
        mockCreate.mockRejectedValueOnce({ response: { status: 409, data: { error: 'Element Login.Email already exists in shop' } } });
        const { onCreated } = renderDialog({ application: 'shop' });
        type('Page', 'Login');
        type('Name', 'Email');
        type('Locator 1 value', 'email');
        fireEvent.click(screen.getByRole('button', { name: 'Create element' }));
        expect(await screen.findByText('Element Login.Email already exists in shop')).toBeInTheDocument();
        expect(onCreated).not.toHaveBeenCalled();
    });

    it('Cancel closes without creating', () => {
        const { onClose } = renderDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(onClose).toHaveBeenCalled();
        expect(mockCreate).not.toHaveBeenCalled();
    });
});
