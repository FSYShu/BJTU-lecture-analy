import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import CourseList from './pages/CourseList';
import CourseDetail from './pages/CourseDetail';
import AdminAuth from './pages/AdminAuth';

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<CourseList />} />
        <Route path="/courses/:courseKey" element={<CourseDetail />} />
        <Route path="/admin/auth" element={<AdminAuth />} />
      </Route>
    </Routes>
  );
}
