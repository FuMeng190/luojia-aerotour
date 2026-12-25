// Standalone CPU audit of the actual .splat bytes. Front-to-back 3DGS projection.
#include <Eigen/Dense>
#include <Eigen/Geometry>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <iostream>
#include <vector>
using namespace Eigen;
struct Splat {
    float x[3], scale[3];
    unsigned char rgba[4], q[4];
};
static_assert(sizeof(Splat)==32);
struct Projected {
    float depth;
    int index;
    float x,y;
};
int main(int argc, char** argv) {
    if (argc!=2) return 1;
    std::ifstream f(argv[1], std::ios::binary|std::ios::ate);
    if (!f) return 2;
    std::vector<Splat> cloud(f.tellg()/32);
    f.seekg(0);
    if (!f.read(reinterpret_cast<char*>(cloud.data()), cloud.size()*32)) return 3;
    Vector3f eye, target;
    float fov;
    int w, h;
    while(std::cin >> eye.x() >> eye.y() >> eye.z() >> target.x() >> target.y() >> target.z()
                  >> fov >> w >> h) {
        Matrix3f R;
        R.row(2)=(target-eye).normalized();
        R.row(0)=R.row(2).cross(Vector3f::UnitY()).normalized();
        R.row(1)=R.row(2).cross(R.row(0));
        const float focal=.5f*h/std::tan(fov*float(M_PI)/360);
        std::vector<Projected> order;
        for (int i=0; i<int(cloud.size()); ++i) {
            Vector3f p=R*(Map<const Vector3f>(cloud[i].x)-eye);
            if (p.z()<.04f) continue;
            float u=p.x()*focal/p.z()+w*.5f, v=p.y()*focal/p.z()+h*.5f;
            if (u>-80 && v>-80 && u<w+80 && v<h+80) order.push_back({p.z(),i,u,v});
        }
        std::sort(order.begin(), order.end(), [](auto a,auto b){return a.depth<b.depth;});
        std::vector<Vector4f> pixels(w*h, Vector4f::Zero());
        for(auto p : order) {
            auto& s=cloud[p.index];
            Quaternionf q(s.q[0]-128,s.q[1]-128,s.q[2]-128,s.q[3]-128);
            Matrix<float,2,3> J;
            J << focal,0,w*.5f-p.x, 0,focal,h*.5f-p.y;
            Matrix<float,2,3> A=J/p.depth * R * q.normalized().toRotationMatrix()
                * Map<const Vector3f>(s.scale).asDiagonal();
            Matrix2f C=A*A.transpose()+.3f*Matrix2f::Identity();
            Matrix2f inv=C.inverse();
            float ex=3*std::sqrt(C(0,0)), ey=3*std::sqrt(C(1,1));
            Vector4f color(s.rgba[0]/255.f,s.rgba[1]/255.f,s.rgba[2]/255.f,1.f);
            for (int y=std::max(0,int(p.y-ey));y<=std::min(h-1,int(p.y+ey));++y)
                for (int x=std::max(0,int(p.x-ex));x<=std::min(w-1,int(p.x+ex));++x) {
                    auto& pix=pixels[y*w+x];
                    if(pix.w()>.995f) continue;
                    Vector2f d(x+.5f-p.x,y+.5f-p.y);
                    float a=-.5f*d.dot(inv*d);
                    if (a < -4.5f) continue;
                    pix += color*((1-pix.w())*std::min(.99f,s.rgba[3]/255.f*std::exp(a)));
                }
        }
        for(auto p:pixels) std::cout.write(reinterpret_cast<char*>(p.data()), 16);
    }
}
