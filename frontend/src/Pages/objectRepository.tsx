import { Box, ThemeProvider } from '@mui/material';
import MainLayout from '../Components/Layout/MainLayout';
import theme from '../Theme/theme';
import { ObjectRepositoryView } from '../Components/automation/ObjectRepositoryView';

// OR-01..OR-03 (automation Phase 1): /projects/:projectId/automation/elements.
export default function ObjectRepository(): JSX.Element {
    return (
        <MainLayout>
            <ThemeProvider theme={theme}>
                {/* Clears the fixed app bar, as the Reports page does. */}
                <Box mt="8vh">
                    <ObjectRepositoryView />
                </Box>
            </ThemeProvider>
        </MainLayout>
    );
}
